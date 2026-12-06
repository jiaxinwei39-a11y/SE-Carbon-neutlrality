package com.gts.admin;

import com.gts.audit.AuditRepository;
import com.gts.auth.LoginUser;
import com.gts.common.Api;
import com.gts.mall.MallDto;
import com.gts.mall.MallService;
import com.gts.order.OrderDto;
import com.gts.order.OrderMapper;
import com.gts.order.OrderRepository;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 管理端商品维护与全平台订单查询。
 *
 * 每次改动都写审计日志（操作人、前后值、原因）并与业务修改在同一事务，
 * 对应 NFR-08"改了必有痕"。
 */
@Service
public class AdminService {

    private static final DateTimeFormatter ID_TS = DateTimeFormatter.ofPattern("yyyyMMddHHmmss");

    private final AdminRepository admin;
    private final OrderRepository orders;
    private final AuditRepository audit;
    private final TransactionTemplate tx;

    public AdminService(AdminRepository admin, OrderRepository orders, AuditRepository audit,
                        PlatformTransactionManager transactionManager) {
        this.admin = admin;
        this.orders = orders;
        this.audit = audit;
        this.tx = new TransactionTemplate(transactionManager);
    }

    public Api.Page<MallDto.ProductVo> listProducts(int page, int size) {
        int p = page < 1 ? 1 : page;
        int s = size < 1 ? 10 : Math.min(size, 100);
        List<MallDto.ProductVo> items = admin.listProducts(p, s).stream()
                .map(r -> new MallDto.ProductVo(r.productId(), r.name(), r.icon(), r.points(),
                        r.stock(), r.status(), r.description()))
                .toList();
        return new Api.Page<>(items, admin.countProducts(), p, s);
    }

    public MallDto.ProductVo createProduct(LoginUser adminUser, AdminDto.ProductCreateRequest req) {
        return tx.execute(status -> {
            // 注意：这里必须用 LocalDateTime 格式化，LocalTime 没有年份字段会抛异常
            String productId = "P" + LocalDateTime.now(com.gts.common.TimeUtil.ZONE).format(ID_TS)
                    + productIdSuffix();
            long merchantId = admin.firstMerchantId();
            if (merchantId == 0) {
                throw new Api.BizException(Api.Codes.SERVER_ERROR, 500, "缺少商户基础数据，请先执行 seed.sql");
            }
            final String name = requireName(req.name());
            final String icon = requireIcon(req.icon() == null || req.icon().isBlank() ? "🎁" : req.icon().trim());
            final String desc = requireDescription(req.description());
            // 严格整数校验：1.5 / 2.9 一律拒绝，不能被 Jackson 截断（#14）
            final long points = requireIntegral(req.points(), 1, 1_000_000,
                    Api.Codes.PRODUCT_POINTS_INVALID, "商品积分单价须为正整数");
            final int stock = Math.toIntExact(requireIntegral(req.stock(), 0, 1_000_000,
                    Api.Codes.PRODUCT_STOCK_INVALID, "库存须为不小于 0 的整数"));
            admin.insertProduct(productId, merchantId, name, icon, points, stock, "ON", desc);
            java.util.Map<String, Object> created = new java.util.LinkedHashMap<>();
            created.put("points", points);
            created.put("stock", stock);
            created.put("status", "ON");
            created.put("name", name);
            created.put("icon", icon);
            created.put("description", desc);
            audit.record("PRODUCT_STOCK", productId, "CREATE", null, toJson(created),
                    adminUser.id(), "新增商品");
            return toVo(productId);
        });
    }

    public MallDto.ProductVo updateProduct(LoginUser adminUser, String productId,
                                           AdminDto.ProductUpdateRequest req) {
        AdminRepository.AdminProductRow before = requireProduct(productId);
        return tx.execute(status -> {
            String icon = (req.icon() == null || req.icon().isBlank()) ? before.icon() : req.icon().trim();
            // PUT 虽已 deprecated，仍要拒绝小数，避免 1.5 被截断成 1
            final long points = requireIntegral(req.points(), 1, 1_000_000,
                    Api.Codes.PRODUCT_POINTS_INVALID, "商品积分单价须为正整数");
            final String desc = requireDescription(req.description());
            admin.updateProduct(productId, req.name().trim(), icon, points, desc);
            java.util.Map<String, Object> b = snapshot(before);
            java.util.Map<String, Object> a = snapshot(before);
            a.put("name", req.name().trim());
            a.put("icon", icon);
            a.put("points", points);
            a.put("description", desc);
            audit.record("PRODUCT_STOCK", productId, "UPDATE", toJson(b), toJson(a),
                    adminUser.id(), "编辑商品");
            return toVo(productId);
        });
    }

    public MallDto.ProductVo changeStatus(LoginUser adminUser, String productId, String status) {
        AdminRepository.AdminProductRow before = requireProduct(productId);
        return tx.execute(status2 -> {
            admin.updateProductStatus(productId, status);
            java.util.Map<String, Object> b = snapshot(before);
            java.util.Map<String, Object> a = snapshot(before);
            a.put("status", status);
            audit.record("PRODUCT_STOCK", productId, "UPDATE", toJson(b), toJson(a),
                    adminUser.id(), "上下架");
            return toVo(productId);
        });
    }

    public MallDto.ProductVo setStock(LoginUser adminUser, String productId, int stock) {
        AdminRepository.AdminProductRow before = requireProduct(productId);
        return tx.execute(status -> {
            admin.updateProductStock(productId, stock);
            java.util.Map<String, Object> b = snapshot(before);
            java.util.Map<String, Object> a = snapshot(before);
            a.put("stock", stock);
            audit.record("PRODUCT_STOCK", productId, "UPDATE", toJson(b), toJson(a),
                    adminUser.id(), "调整库存");
            return toVo(productId);
        });
    }

    /**
     * 商品部分更新（v1 规范接口，与前端 PATCH 对齐）。
     *
     * 为什么用 PATCH 而不是三个独立端点：改价、改库存、上下架是同一资源的部分更新，
     * 一个请求提交多个字段时只产生一条审计记录，也不会出现"改价成功、改库存失败"的半截状态。
     * 先锁商品行，避免两个管理员并发修改时后写覆盖先写。
     */
    public MallDto.ProductVo patchProduct(LoginUser adminUser, String productId,
                                          AdminDto.ProductPatchRequest req) {
        if (req.points() == null && req.stock() == null && req.status() == null
                && req.name() == null && req.icon() == null && req.description() == null) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "请至少提交一个待修改字段");
        }

        // 先把所有字段校验完，再进事务落盘：任何一个不合法，商品一个字段都不改。
        // 用 BigDecimal 接收而不是 Long/Integer：Jackson 会把 1.9 静默截成 1，
        // 那样"必须整数"的契约就形同虚设（评审实测过 {"points":1.9} 返回 200 并存成 1）。
        final Long points = req.points() == null ? null
                : requireIntegral(req.points(), 1, 1_000_000, Api.Codes.PRODUCT_POINTS_INVALID,
                        "商品积分单价须为正整数");
        final Integer stock = req.stock() == null ? null
                : Math.toIntExact(requireIntegral(req.stock(), 0, 1_000_000, Api.Codes.PRODUCT_STOCK_INVALID,
                        "库存须为不小于 0 的整数"));
        if (req.status() != null && !java.util.Set.of("ON", "OFF").contains(req.status())) {
            throw new Api.BizException(Api.Codes.PRODUCT_STATUS_INVALID, 400, "商品状态只能是 ON 或 OFF");
        }
        final String name = req.name() == null ? null : requireName(req.name());
        final String icon = req.icon() == null ? null : requireIcon(req.icon());
        // 是否修改说明按"请求里有没有这个字段"判断，而不是规范化后的值：
        // 高泽的契约里 description="" 表示清空，与"未传"必须是两种行为（评审意见 P2）。
        final boolean touchDescription = req.description() != null;
        final String desc = touchDescription ? requireDescription(req.description()) : null;

        return tx.execute(status -> {
            AdminRepository.AdminProductRow before = admin.findProductForUpdate(productId)
                    .orElseThrow(() -> new Api.BizException(Api.Codes.PRODUCT_NOT_FOUND, 404, "商品不存在"));

            if (name != null) {
                admin.updateProductName(productId, name);
            }
            if (icon != null) {
                admin.updateProductIcon(productId, icon);
            }
            if (touchDescription) {
                if (desc == null) {
                    admin.clearProductDescription(productId);
                } else {
                    admin.updateProductDescription(productId, desc);
                }
            }
            if (points != null) {
                admin.updateProductPoints(productId, points);
            }
            if (stock != null) {
                admin.updateProductStock(productId, stock);
            }
            if (req.status() != null) {
                admin.updateProductStatus(productId, req.status());
            }

            java.util.Map<String, Object> b = snapshot(before);
            java.util.Map<String, Object> a = snapshot(before);
            if (points != null) {
                a.put("points", points);
            }
            if (stock != null) {
                a.put("stock", stock);
            }
            if (req.status() != null) {
                a.put("status", req.status());
            }
            if (name != null) {
                a.put("name", name);
            }
            if (icon != null) {
                a.put("icon", icon);
            }
            if (touchDescription) {
                a.put("description", desc);   // 允许 null：表示清空
            }
            audit.record("PRODUCT_STOCK", productId, "UPDATE", toJson(b), toJson(a),
                    adminUser.id(), "商品部分更新");

            return toVo(productId);
        });
    }

    /**
     * 严格整数校验：必须是整数（不能带小数）且在 [min, max] 内。
     * 注意不能用 Long/Integer 直接接收——Jackson 会把 1.9 截断成 1，静默通过。
     */
    // Spring Boot 4 / Spring 7 默认 Jackson 3，包名是 tools.jackson（不是 com.fasterxml）
    private static final tools.jackson.databind.ObjectMapper JSON =
            tools.jackson.databind.json.JsonMapper.builder().build();

    /** 商品当前状态的审计快照；值可以是 null（Jackson 会写成 JSON null） */
    private static java.util.Map<String, Object> snapshot(AdminRepository.AdminProductRow r) {
        java.util.Map<String, Object> m = new java.util.LinkedHashMap<>();
        m.put("points", r.points());
        m.put("stock", r.stock());
        m.put("status", r.status());
        m.put("name", r.name());
        m.put("icon", r.icon());
        m.put("description", r.description());
        return m;
    }

    /**
     * 审计前后值必须用 JSON 序列化生成。
     * 直接字符串拼接时，name/icon/description 里只要出现双引号或反斜杠，
     * 拼出的就不是合法 JSON，t_audit_log 的 JSON 列会拒绝写入并让业务事务一起回滚。
     */
    private static String toJson(java.util.Map<String, Object> m) {
        try {
            return JSON.writeValueAsString(m);
        } catch (RuntimeException e) {
            throw new Api.BizException(Api.Codes.SERVER_ERROR, 500, "审计内容序列化失败");
        }
    }

    /** 商品名称：1–128 字符，去掉首尾空白 */
    private static String requireName(String raw) {
        String v = raw == null ? "" : raw.trim();
        if (v.isEmpty() || v.codePointCount(0, v.length()) > 128) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "商品名称须为 1-128 个字符");
        }
        return v;
    }

    /** 商品图标：1–255 个字符（emoji 或图片 URL） */
    private static String requireIcon(String raw) {
        String v = raw == null ? "" : raw.trim();
        if (v.isEmpty() || v.codePointCount(0, v.length()) > 255) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "商品图标须为 1-255 个字符");
        }
        return v;
    }

    /** 商品说明：允许空；最多 255 个字符 */
    private static String requireDescription(String raw) {
        String v = raw == null ? "" : raw.trim();
        if (v.codePointCount(0, v.length()) > 255) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "商品说明最多 255 个字符");
        }
        return v.isEmpty() ? null : v;
    }

    private static long requireIntegral(java.math.BigDecimal value, long min, long max, int code, String message) {
        if (value.remainder(java.math.BigDecimal.ONE).compareTo(java.math.BigDecimal.ZERO) != 0
                || value.compareTo(java.math.BigDecimal.valueOf(min)) < 0
                || value.compareTo(java.math.BigDecimal.valueOf(max)) > 0) {
            throw new Api.BizException(code, 400, message);
        }
        return value.longValueExact();
    }

    public Api.Page<OrderDto.OrderVo> listOrders(int page, int size) {
        int p = page < 1 ? 1 : page;
        int s = size < 1 ? 10 : Math.min(size, 100);
        List<OrderDto.OrderVo> items = orders.listAll(p, s).stream()
                .map(OrderMapper::toVo).toList();
        return new Api.Page<>(items, orders.countAll(), p, s);
    }

    /** 用户列表（只读）。完整的用户启停属于 #17，本次先满足管理端页面 */
    public Api.Page<com.gts.auth.AuthDto.UserVo> listUsers(int page, int size) {
        int p = page < 1 ? 1 : page;
        int s = size < 1 ? 10 : Math.min(size, 100);
        List<com.gts.auth.AuthDto.UserVo> items = admin.listUsers(p, s).stream()
                .map(u -> new com.gts.auth.AuthDto.UserVo(
                        u.userId(), u.nickname(), u.phone(), u.role(), u.avatarText(), u.points(), u.status()))
                .toList();
        return new Api.Page<>(items, admin.countUsers(), p, s);
    }

    /**
     * #17：启用/停用普通用户。
     * 停用后无需删会话：SessionRepository.findValid 带有 u.status='ENABLED' 过滤，
     * 旧 token 下一次请求即被 401 拒绝。
     */
    public com.gts.auth.AuthDto.UserVo updateUserStatus(LoginUser adminUser, String userId,
                                                        String status, String reason) {
        final String target = status == null ? "" : status.trim().toUpperCase();
        if (!java.util.Set.of("ENABLED", "DISABLED").contains(target)) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "状态只能是 ENABLED 或 DISABLED");
        }
        final String rsn = reason == null ? "" : reason.trim();
        if (rsn.isEmpty()) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "请填写变更原因");
        }
        if (rsn.codePointCount(0, rsn.length()) > 255) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "变更原因最多 255 个字符");
        }
        return tx.execute(st -> {
            AdminRepository.AdminUserStatusRow before = admin.findUserForUpdate(userId)
                    .orElseThrow(() -> new Api.BizException(Api.Codes.USER_NOT_FOUND, 404, "用户不存在"));
            if ("ADMIN".equals(before.role())) {
                throw new Api.BizException(Api.Codes.FORBIDDEN, 403, "管理员账户不能停用");
            }
            if (before.id() == adminUser.id()) {
                throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "不能修改自己的账户状态");
            }
            admin.updateUserStatus(before.id(), target);
            audit.record("USER_STATUS", userId, "UPDATE",
                    "{\"status\":\"" + before.status() + "\"}",
                    "{\"status\":\"" + target + "\"}", adminUser.id(), rsn);
            return new com.gts.auth.AuthDto.UserVo(before.userId(), before.nickname(), before.phone(),
                    before.role(), before.avatarText(), before.points(), target);
        });
    }

    /**
     * #17：运营统计（只读聚合，区间左闭右开）。
     * 商户汇总只统计已履约订单的积分口径，不形成现金结算；未实现项在 notImplemented 里标注。
     */
    public AdminDto.AdminStatsVo stats(String fromText, String toText) {
        java.time.LocalDateTime to = parseBoundary(toText,
                java.time.LocalDateTime.now(com.gts.common.TimeUtil.ZONE), true);
        java.time.LocalDateTime from = parseBoundary(fromText, to.minusDays(30), false);
        if (!from.isBefore(to)) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "开始时间必须早于结束时间");
        }
        return new AdminDto.AdminStatsVo(
                from.toLocalDate().toString(),
                to.minusNanos(1).toLocalDate().toString(),
                admin.countUsers(),
                admin.countUsersByStatus("ENABLED"),
                admin.countUsersByStatus("DISABLED"),
                admin.countTripsBetween(from, to),
                admin.sumReductionBetween(from, to),
                admin.sumLedgerBetween("EARN", from, to),
                admin.countOrdersByStatus("CREATED", from, to),
                admin.countOrdersByStatus("FULFILLED", from, to),
                admin.countOrdersByStatus("CANCELLED", from, to),
                admin.sumLedgerBetween("SPEND", from, to),
                admin.sumLedgerBetween("REVERSE", from, to),
                admin.topFulfilledProducts(from, to, 5),
                List.of("现金结算未实现：商户汇总只按积分口径统计已履约订单，不产生结算单",
                        "商户分账与报表导出未实现"));
    }

    private static java.time.LocalDateTime parseBoundary(String text, java.time.LocalDateTime fallback,
                                                         boolean exclusiveEnd) {
        if (text == null || text.isBlank()) {
            return fallback;
        }
        String v = text.trim();
        try {
            if (v.length() == 10) {
                java.time.LocalDate d = java.time.LocalDate.parse(v);
                return exclusiveEnd ? d.plusDays(1).atStartOfDay() : d.atStartOfDay();
            }
            return com.gts.common.TimeUtil.parseIso(v);
        } catch (RuntimeException e) {
            throw new Api.BizException(Api.Codes.PARAM_INVALID, 400, "时间格式应为 yyyy-MM-dd 或 ISO 时间");
        }
    }

    /** 管理端概览（只读聚合）。完整的运营统计属 #17，这里先保证页面可用 */
    public AdminDto.DashboardVo dashboard() {
        return new AdminDto.DashboardVo(
                admin.countUsersByRole("USER"),
                admin.countTrips(),
                admin.sumReduction(),
                admin.sumEarnedPoints(),
                admin.modeDistribution(),
                admin.dailyTrend());
    }

    /* ------------------------------------------------------------------ */

    private AdminRepository.AdminProductRow requireProduct(String productId) {
        return admin.findProduct(productId)
                .orElseThrow(() -> new Api.BizException(Api.Codes.PRODUCT_NOT_FOUND, 404, "商品不存在"));
    }

    private MallDto.ProductVo toVo(String productId) {
        AdminRepository.AdminProductRow r = requireProduct(productId);
        return new MallDto.ProductVo(r.productId(), r.name(), r.icon(), r.points(), r.stock(),
                r.status(), r.description());
    }

    private static int productIdSuffix() {
        return java.util.concurrent.ThreadLocalRandom.current().nextInt(1000, 10000);
    }
}
