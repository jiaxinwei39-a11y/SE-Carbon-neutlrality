package com.gts.admin;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** 管理端：商品维护与规则版本化 */
@Repository
public class AdminRepository {

    public record AdminProductRow(
            long id,
            String productId,
            String name,
            String icon,
            long points,
            int stock,
            String status,
            String description) {
    }

    public record RuleRow(
            long id,
            String ruleId,
            String mode,
            BigDecimal baseFactor,
            BigDecimal modeFactor,
            BigDecimal pointsRatio,
            LocalDateTime effectiveFrom,
            LocalDateTime effectiveTo,
            String version,
            String status,
            String changeReason) {
    }

    private static final RowMapper<AdminProductRow> PRODUCT_ROW = (rs, i) -> new AdminProductRow(
            rs.getLong("id"), rs.getString("product_id"), rs.getString("name"), rs.getString("icon"),
            rs.getLong("points"), rs.getInt("stock"), rs.getString("status"), rs.getString("description"));

    private static final RowMapper<RuleRow> RULE_ROW = (rs, i) -> new RuleRow(
            rs.getLong("id"), rs.getString("rule_id"), rs.getString("mode"),
            rs.getBigDecimal("base_factor"), rs.getBigDecimal("mode_factor"), rs.getBigDecimal("points_ratio"),
            rs.getObject("effective_from", LocalDateTime.class),
            rs.getObject("effective_to", LocalDateTime.class),
            rs.getString("version"), rs.getString("status"), rs.getString("change_reason"));

    private final JdbcTemplate jdbc;

    public AdminRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /* ---------------- 商品 ---------------- */

    public List<AdminProductRow> listProducts(int page, int size) {
        return jdbc.query("""
                SELECT id, product_id, name, icon, points, stock, status, description
                FROM t_product ORDER BY id LIMIT ? OFFSET ?
                """, PRODUCT_ROW, size, (page - 1) * size);
    }

    public long countProducts() {
        Long n = jdbc.queryForObject("SELECT COUNT(*) FROM t_product", Long.class);
        return n == null ? 0 : n;
    }

    public Optional<AdminProductRow> findProduct(String productId) {
        List<AdminProductRow> rows = jdbc.query("""
                SELECT id, product_id, name, icon, points, stock, status, description
                FROM t_product WHERE product_id = ?
                """, PRODUCT_ROW, productId);
        return rows.stream().findFirst();
    }

    /** 部分更新前锁行：同一商品的并发修改必须排队，避免最后一次写入覆盖别人 */
    public Optional<AdminProductRow> findProductForUpdate(String productId) {
        List<AdminProductRow> rows = jdbc.query("""
                SELECT id, product_id, name, icon, points, stock, status, description
                FROM t_product WHERE product_id = ? FOR UPDATE
                """, PRODUCT_ROW, productId);
        return rows.stream().findFirst();
    }

    public void updateProductPoints(String productId, long points) {
        jdbc.update("UPDATE t_product SET points = ?, version = version + 1 WHERE product_id = ?",
                points, productId);
    }

    public void insertProduct(String productId, long merchantId, String name, String icon,
                              long points, int stock, String status, String description) {
        jdbc.update("""
                INSERT INTO t_product (product_id, merchant_id, name, icon, points, stock, status, description)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, productId, merchantId, name, icon, points, stock, status, description);
    }

    public void updateProduct(String productId, String name, String icon, long points, String description) {
        jdbc.update("""
                UPDATE t_product SET name = ?, icon = ?, points = ?, description = ?, version = version + 1
                WHERE product_id = ?
                """, name, icon, points, description, productId);
    }

    public void updateProductName(String productId, String name) {
        jdbc.update("UPDATE t_product SET name = ? WHERE product_id = ?", name, productId);
    }

    public void updateProductIcon(String productId, String icon) {
        jdbc.update("UPDATE t_product SET icon = ? WHERE product_id = ?", icon, productId);
    }

    public void updateProductDescription(String productId, String description) {
        jdbc.update("UPDATE t_product SET description = ? WHERE product_id = ?", description, productId);
    }

    /** 清空说明：显式写 NULL，避免驱动对 null 参数推断类型失败 */
    public void clearProductDescription(String productId) {
        jdbc.update("UPDATE t_product SET description = NULL WHERE product_id = ?", productId);
    }

    public void updateProductStatus(String productId, String status) {
        jdbc.update("UPDATE t_product SET status = ?, version = version + 1 WHERE product_id = ?",
                status, productId);
    }

    public void updateProductStock(String productId, int stock) {
        jdbc.update("UPDATE t_product SET stock = ?, version = version + 1 WHERE product_id = ?",
                stock, productId);
    }

    public long firstMerchantId() {
        Long id = jdbc.queryForObject("SELECT id FROM t_merchant ORDER BY id LIMIT 1", Long.class);
        return id == null ? 0L : id;
    }

    /* ---------------- 用户（#17 只读部分，先满足管理端列表） ---------------- */

    public record AdminUserRow(
            String userId, String nickname, String phone, String role, String avatarText, long points,
            String status) {
    }

    private static final RowMapper<AdminUserRow> USER_ROW = (rs, i) -> new AdminUserRow(
            rs.getString("user_id"), rs.getString("nickname"), rs.getString("phone"),
            rs.getString("role"), rs.getString("avatar_text"), rs.getLong("balance"),
            rs.getString("status"));

    public List<AdminUserRow> listUsers(int page, int size) {
        return jdbc.query("""
                SELECT u.user_id, u.nickname, u.phone, u.role, u.avatar_text, a.balance, u.status
                FROM t_user u JOIN t_point_account a ON a.user_id = u.id
                ORDER BY u.id LIMIT ? OFFSET ?
                """, USER_ROW, size, (page - 1) * size);
    }

    public long countUsers() {
        Long n = jdbc.queryForObject("SELECT COUNT(*) FROM t_user", Long.class);
        return n == null ? 0 : n;
    }

    /* ---------------- 用户启停（#17） ---------------- */

    public record AdminUserStatusRow(long id, String userId, String nickname, String phone,
                                     String role, String status, String avatarText, long points) {
    }

    public java.util.Optional<AdminUserStatusRow> findUserForUpdate(String userId) {
        List<AdminUserStatusRow> rows = jdbc.query("""
                SELECT u.id, u.user_id, u.nickname, u.phone, u.role, u.status, u.avatar_text, a.balance
                FROM t_user u JOIN t_point_account a ON a.user_id = u.id
                WHERE u.user_id = ? FOR UPDATE
                """, (rs, i) -> new AdminUserStatusRow(
                rs.getLong("id"), rs.getString("user_id"), rs.getString("nickname"),
                rs.getString("phone"), rs.getString("role"), rs.getString("status"),
                rs.getString("avatar_text"), rs.getLong("balance")), userId);
        return rows.stream().findFirst();
    }

    public void updateUserStatus(long id, String status) {
        jdbc.update("UPDATE t_user SET status = ? WHERE id = ?", status, id);
    }

    /* ---------------- 运营统计区间聚合（#17） ---------------- */

    public long countUsersByStatus(String status) {
        Long n = jdbc.queryForObject("SELECT COUNT(*) FROM t_user WHERE status = ?", Long.class, status);
        return n == null ? 0 : n;
    }

    public long countTripsBetween(LocalDateTime from, LocalDateTime to) {
        Long n = jdbc.queryForObject(
                "SELECT COUNT(*) FROM t_trip WHERE created_at >= ? AND created_at < ?", Long.class, from, to);
        return n == null ? 0 : n;
    }

    public BigDecimal sumReductionBetween(LocalDateTime from, LocalDateTime to) {
        BigDecimal v = jdbc.queryForObject(
                "SELECT COALESCE(SUM(reduction_kg), 0) FROM t_trip WHERE created_at >= ? AND created_at < ?",
                BigDecimal.class, from, to);
        return v == null ? BigDecimal.ZERO : v;
    }

    /** 流水金额合计：SPEND 在库里是负数，返回正数更直观 */
    public long sumLedgerBetween(String type, LocalDateTime from, LocalDateTime to) {
        Long v = jdbc.queryForObject(
                "SELECT COALESCE(SUM(ABS(amount)), 0) FROM t_point_ledger WHERE type = ? AND created_at >= ? AND created_at < ?",
                Long.class, type, from, to);
        return v == null ? 0 : v;
    }

    public long countOrdersByStatus(String status, LocalDateTime from, LocalDateTime to) {
        Long n = jdbc.queryForObject(
                "SELECT COUNT(*) FROM t_redemption_order WHERE status = ? AND created_at >= ? AND created_at < ?",
                Long.class, status, from, to);
        return n == null ? 0 : n;
    }

    /** 商户汇总：只统计已履约订单，按订单快照里的商品名分组 */
    public List<AdminDto.ProductStatVo> topFulfilledProducts(LocalDateTime from, LocalDateTime to, int limit) {
        return jdbc.query("""
                SELECT product_id, product_name, SUM(quantity) AS qty, SUM(total_points) AS pts
                FROM t_redemption_order
                WHERE status = 'FULFILLED' AND created_at >= ? AND created_at < ?
                GROUP BY product_id, product_name
                ORDER BY pts DESC
                LIMIT ?
                """, (rs, i) -> new AdminDto.ProductStatVo(
                rs.getString("product_id"), rs.getString("product_name"),
                rs.getLong("qty"), rs.getLong("pts")), from, to, limit);
    }

    /* ---------------- 概览统计（只读聚合） ---------------- */

    public long countUsersByRole(String role) {
        Long n = jdbc.queryForObject("SELECT COUNT(*) FROM t_user WHERE role = ?", Long.class, role);
        return n == null ? 0 : n;
    }

    public long countTrips() {
        Long n = jdbc.queryForObject("SELECT COUNT(*) FROM t_trip", Long.class);
        return n == null ? 0 : n;
    }

    public BigDecimal sumReduction() {
        BigDecimal v = jdbc.queryForObject(
                "SELECT COALESCE(SUM(reduction_kg), 0) FROM t_trip", BigDecimal.class);
        return v == null ? BigDecimal.ZERO : v;
    }

    public long sumEarnedPoints() {
        Long v = jdbc.queryForObject(
                "SELECT COALESCE(SUM(amount), 0) FROM t_point_ledger WHERE type = 'EARN'", Long.class);
        return v == null ? 0 : v;
    }

    /** 四种方式固定返回，没有的给 0（前端契约要求） */
    public List<AdminDto.ModeCountVo> modeDistribution() {
        List<AdminDto.ModeCountVo> list = new java.util.ArrayList<>();
        for (String mode : List.of("BUS", "SUBWAY", "BIKE", "WALK")) {
            Long n = jdbc.queryForObject("SELECT COUNT(*) FROM t_trip WHERE mode = ?", Long.class, mode);
            list.add(new AdminDto.ModeCountVo(mode, n == null ? 0 : n));
        }
        return list;
    }

    /** 最近 7 天（含今天）的行程数 */
    public List<AdminDto.DayCountVo> dailyTrend() {
        Map<String, Long> byDate = new java.util.LinkedHashMap<>();
        for (int i = 6; i >= 0; i--) {
            byDate.put(java.time.LocalDate.now(com.gts.common.TimeUtil.ZONE).minusDays(i).toString(), 0L);
        }
        jdbc.queryForList("""
                SELECT DATE(created_at) AS d, COUNT(*) AS c
                FROM t_trip
                WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
                GROUP BY DATE(created_at)
                """).forEach(r -> {
            String d = String.valueOf(r.get("d"));
            if (byDate.containsKey(d)) {
                byDate.put(d, ((Number) r.get("c")).longValue());
            }
        });
        List<AdminDto.DayCountVo> list = new java.util.ArrayList<>();
        byDate.forEach((k, v) -> list.add(new AdminDto.DayCountVo(k.substring(5), v)));
        return list;
    }

    /* ---------------- 规则 ---------------- */

    public List<RuleRow> listRules() {
        return jdbc.query("""
                SELECT id, rule_id, mode, base_factor, mode_factor, points_ratio,
                       effective_from, effective_to, version, status, change_reason
                FROM t_carbon_rule ORDER BY mode, effective_from
                """, RULE_ROW);
    }

    public List<RuleRow> listRulesByMode(String mode) {
        return jdbc.query("""
                SELECT id, rule_id, mode, base_factor, mode_factor, points_ratio,
                       effective_from, effective_to, version, status, change_reason
                FROM t_carbon_rule WHERE mode = ? ORDER BY effective_from
                """, RULE_ROW, mode);
    }

    /** 加锁读：拿到串行化闸门之后必须用当前读，否则会基于旧快照判断重叠 */
    public List<RuleRow> listRulesByModeForUpdate(String mode) {
        return jdbc.query("""
                SELECT id, rule_id, mode, base_factor, mode_factor, points_ratio,
                       effective_from, effective_to, version, status, change_reason
                FROM t_carbon_rule WHERE mode = ? ORDER BY effective_from FOR UPDATE
                """, RULE_ROW, mode);
    }

    /**
     * 规则串行化：先锁 t_rule_mode_lock 对应行，同一出行方式的规则变更因此排队。
     * 数据库无法用 CHECK 表达"区间不重叠"，这里就是那个互斥点。
     */
    public void lockMode(String mode) {
        List<String> rows = jdbc.queryForList(
                "SELECT travel_mode FROM t_rule_mode_lock WHERE travel_mode = ? FOR UPDATE",
                String.class, mode);
        if (rows.isEmpty()) {
            throw new IllegalStateException("规则锁表缺少出行方式：" + mode);
        }
    }

    public void closeRule(long ruleId, LocalDateTime effectiveTo) {
        jdbc.update("UPDATE t_carbon_rule SET effective_to = ?, status = 'ARCHIVED' WHERE id = ?",
                effectiveTo, ruleId);
    }

    public void insertRule(String ruleId, String mode, BigDecimal baseFactor, BigDecimal modeFactor,
                           BigDecimal pointsRatio, LocalDateTime from, LocalDateTime to, String version,
                           String changeReason) {
        jdbc.update("""
                INSERT INTO t_carbon_rule (rule_id, mode, base_factor, mode_factor, points_ratio,
                                           effective_from, effective_to, version, status, change_reason)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
                """, ruleId, mode, baseFactor, modeFactor, pointsRatio, from, to, version,
                (changeReason == null || changeReason.isBlank()) ? null : changeReason.trim());
    }
}
