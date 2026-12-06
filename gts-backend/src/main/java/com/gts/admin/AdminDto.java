package com.gts.admin;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.math.BigDecimal;
import java.util.List;

/** 管理端 DTO */
public final class AdminDto {

    private AdminDto() {
    }

    /**
     * 新增商品。
     * points / stock 用 BigDecimal 接收：Jackson 会把 1.5 静默截断成 1，
     * 使"必须整数"的校验失效（#14 缺陷），改为在 Service 里严格判定。
     */
    public record ProductCreateRequest(
            @NotBlank(message = "请填写商品名称") String name,
            String icon,
            @NotNull(message = "请填写兑换所需积分") BigDecimal points,
            @NotNull(message = "请填写库存") BigDecimal stock,
            String description) {
    }

    public record ProductUpdateRequest(
            @NotBlank(message = "请填写商品名称") String name,
            String icon,
            @NotNull(message = "请填写兑换所需积分") BigDecimal points,
            String description) {
    }

    public record StatusRequest(
            @NotBlank(message = "请选择状态")
            @Pattern(regexp = "ON|OFF", message = "状态只能是 ON 或 OFF") String status) {
    }

    /**
     * 商品部分更新（v1 规范接口）。
     *
     * 字段为 null 表示不修改。改价、改库存、上下架、改名称/图标/说明都是同一资源的部分更新，
     * 一个请求只产生一条审计记录，也不会出现"改价成功、改库存失败"的半截状态。
     * 数值用 BigDecimal 接收：Jackson 会把 1.9 静默截断成 1，用 BigDecimal 才能返回 40041/40042。
     */
    public record ProductPatchRequest(
            java.math.BigDecimal points,
            java.math.BigDecimal stock,
            String status,
            String name,
            String icon,
            String description) {
    }

    /** #17：用户启停（管理员） */
    public record UserStatusRequest(
            @NotBlank(message = "请选择状态")
            @Pattern(regexp = "ENABLED|DISABLED", message = "状态只能是 ENABLED 或 DISABLED") String status,
            @NotBlank(message = "请填写变更原因") String reason) {
    }

    /**
     * #17：运营统计（只读聚合）。
     * 商户汇总只统计**已履约订单**的积分口径，不形成现金结算；未实现项在 notImplemented 里如实标注。
     */
    public record AdminStatsVo(
            String from,
            String to,
            long userCount,
            long enabledUserCount,
            long disabledUserCount,
            long tripCount,
            BigDecimal totalReductionKg,
            long pointsIssued,
            long orderCreated,
            long orderFulfilled,
            long orderCancelled,
            long pointsSpent,
            long pointsRefunded,
            List<ProductStatVo> topProducts,
            List<String> notImplemented) {
    }

    public record ProductStatVo(String productId, String productName, long quantity, long points) {
    }

    /** 与前端 DashboardData 一致 */
    public record DashboardVo(
            long userCount,
            long tripCount,
            BigDecimal totalReductionKg,
            long totalPointsIssued,
            List<ModeCountVo> modeDistribution,
            List<DayCountVo> dailyTrend) {
    }

    public record ModeCountVo(String mode, long count) {
    }

    public record DayCountVo(String date, long count) {
    }

    public record StockRequest(
            @NotNull(message = "请填写库存")
            @Min(value = 0, message = "库存不能为负") Integer stock) {
    }

    public record RuleCreateRequest(
            @NotBlank(message = "请选择出行方式") String mode,
            @NotNull(message = "请填写基准排放因子") BigDecimal baseFactor,
            @NotNull(message = "请填写方式排放因子") BigDecimal modeFactor,
            @NotNull(message = "请填写积分系数") BigDecimal pointsRatio,
            @NotBlank(message = "请填写生效时间") String effectiveFrom,
            String effectiveTo,
            // 变更原因（规格 #13 / P10）：规则影响所有后续核算，发布必须留下"为什么改"，
            // 落到 t_audit_log.reason。必填、最长 100 字，由 RuleService 校验（给中文提示）。
            String reason) {
    }

    /** 与前端 CarbonRule 一致 */
    public record CarbonRuleVo(
            String ruleId,
            String version,
            String mode,
            BigDecimal baseFactor,
            BigDecimal modeFactor,
            BigDecimal pointsRatio,
            String effectiveFrom,
            String status,
            String changeReason) {
    }

    /** 对账差异项。objectType 取值 TRIP / ORDER / ACCOUNT */
    public record ReconcileItemVo(
            String id,
            String objectType,
            String objectId,
            String checkName,
            BigDecimal expected,
            BigDecimal actual) {
    }

    public record ReconcileResultVo(String checkedAt, List<ReconcileItemVo> items) {
    }
}
