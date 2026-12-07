package com.gts.trip;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/** 行程与碳核算规则的读写 */
@Repository
public class TripRepository {

    /** 行程行（含核算快照） */
    public record TripRow(
            long id,
            String tripId,
            long userId,
            String clientTripId,
            String mode,
            BigDecimal distanceKm,
            String startPlace,
            String endPlace,
            LocalDateTime startTime,
            LocalDateTime endTime,
            BigDecimal baseFactor,
            BigDecimal modeFactor,
            BigDecimal pointsRatio,
            BigDecimal reductionKg,
            long awardedPoints,
            String ruleVersion,
            String status,
            LocalDateTime calculatedAt,
            LocalDateTime createdAt) {
    }

    /** 命中的核算规则 */
    public record RuleRow(
            long id,
            String ruleId,
            String version,
            BigDecimal baseFactor,
            BigDecimal modeFactor,
            BigDecimal pointsRatio) {
    }

    private static final RowMapper<TripRow> ROW = (rs, i) -> new TripRow(
            rs.getLong("id"),
            rs.getString("trip_id"),
            rs.getLong("user_id"),
            rs.getString("client_trip_id"),
            rs.getString("mode"),
            rs.getBigDecimal("distance_km"),
            rs.getString("start_place"),
            rs.getString("end_place"),
            rs.getObject("start_time", LocalDateTime.class),
            rs.getObject("end_time", LocalDateTime.class),
            rs.getBigDecimal("base_factor"),
            rs.getBigDecimal("mode_factor"),
            rs.getBigDecimal("points_ratio"),
            rs.getBigDecimal("reduction_kg"),
            rs.getLong("awarded_points"),
            rs.getString("rule_version"),
            rs.getString("status"),
            rs.getObject("calculated_at", LocalDateTime.class),
            rs.getObject("created_at", LocalDateTime.class));

    private static final String COLS = """
            id, trip_id, user_id, client_trip_id, mode, distance_km, start_place, end_place,
            start_time, end_time, base_factor, mode_factor, points_ratio, reduction_kg,
            awarded_points, rule_version, status, calculated_at, created_at
            """;

    private final JdbcTemplate jdbc;

    public TripRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * 按"行程结束时间"匹配规则，区间左闭右开 [effective_from, effective_to)。
     * 用结束时间而不是开始时间：一条 23:50 开始、次日 00:20 结束的行程，
     * 应该用结束那一刻生效的规则。
     */
    public Optional<RuleRow> findRule(String mode, LocalDateTime endTime) {
        List<RuleRow> rows = jdbc.query("""
                SELECT id, rule_id, version, base_factor, mode_factor, points_ratio
                FROM t_carbon_rule
                WHERE mode = ?
                  AND effective_from <= ?
                  AND (effective_to IS NULL OR effective_to > ?)
                ORDER BY effective_from DESC
                LIMIT 1
                """, (rs, i) -> new RuleRow(
                rs.getLong("id"),
                rs.getString("rule_id"),
                rs.getString("version"),
                rs.getBigDecimal("base_factor"),
                rs.getBigDecimal("mode_factor"),
                rs.getBigDecimal("points_ratio")),
                mode, endTime, endTime);
        return rows.stream().findFirst();
    }

    /**
     * 把「同一用户的行程上报」串行化：在事务内先锁住该用户行（当前读），
     * 之后的幂等回查、同路段查重、插入都在同一把锁下完成。
     *
     * 只靠 t_trip(user_id, client_trip_id) 唯一键挡不住「换 clientTripId 的同一段路」：
     * 两个并发事务都能通过普通快照读的查重，然后各自插入一条，等于双发积分。
     */
    public void lockUser(long userId) {
        jdbc.queryForObject("SELECT id FROM t_user WHERE id = ? FOR UPDATE", Long.class, userId);
    }

    public Optional<TripRow> findByClientTripId(long userId, String clientTripId) {
        List<TripRow> rows = jdbc.query(
                "SELECT " + COLS + " FROM t_trip WHERE user_id = ? AND client_trip_id = ?",
                ROW, userId, clientTripId);
        return rows.stream().findFirst();
    }

    /**
     * 冲突回查专用：加锁读（当前读）。
     *
     * 普通 SELECT 在 REPEATABLE READ 下读的是事务开始时的快照，
     * 看不到并发对手刚提交的行；FOR UPDATE 读的是最新已提交数据。
     */
    public Optional<TripRow> findByClientTripIdForUpdate(long userId, String clientTripId) {
        List<TripRow> rows = jdbc.query(
                "SELECT " + COLS + " FROM t_trip WHERE user_id = ? AND client_trip_id = ? FOR UPDATE",
                ROW, userId, clientTripId);
        return rows.stream().findFirst();
    }

    public Optional<TripRow> findByTripId(long userId, String tripId) {
        List<TripRow> rows = jdbc.query(
                "SELECT " + COLS + " FROM t_trip WHERE user_id = ? AND trip_id = ?",
                ROW, userId, tripId);
        return rows.stream().findFirst();
    }

    /**
     * 查同一用户、同方式、同起终点且时间区间重叠的行程。
     * 用于拦截「同一段出行改个 clientTripId 再报一次」的刷分行为；
     * 区间按半开 [start, end) 处理：旧的 start &lt; 新的 end，且新的 start &lt; 旧的 end。
     *
     * 必须是加锁读（当前读）：普通 SELECT 在 REPEATABLE READ 下只看事务快照，
     * 并发事务刚插入的同一段行程看不到，查重就形同虚设。
     */
    public List<TripRow> findOverlappingForUpdate(long userId, String mode, String startPlace, String endPlace,
                                                  LocalDateTime start, LocalDateTime end) {
        return jdbc.query("SELECT " + COLS + " FROM t_trip WHERE user_id = ? AND mode = ?"
                        + " AND start_place = ? AND end_place = ? AND start_time < ? AND end_time > ?"
                        + " ORDER BY start_time DESC LIMIT 1 FOR UPDATE",
                ROW, userId, mode, startPlace, endPlace, end, start);
    }

    public void insert(long userId, String tripId, String clientTripId, String mode, BigDecimal distanceKm,
                       String startPlace, String endPlace, LocalDateTime startTime, LocalDateTime endTime,
                       RuleRow rule, BigDecimal reductionKg, long awardedPoints, LocalDateTime calculatedAt) {
        jdbc.update("""
                INSERT INTO t_trip (trip_id, user_id, client_trip_id, mode, distance_km, start_place, end_place,
                                    start_time, end_time, base_factor, mode_factor, points_ratio,
                                    reduction_kg, awarded_points, rule_id, rule_version, status, calculated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POINTED', ?)
                """,
                tripId, userId, clientTripId, mode, distanceKm, startPlace, endPlace,
                startTime, endTime,
                rule.baseFactor(), rule.modeFactor(), rule.pointsRatio(),
                reductionKg, awardedPoints, rule.id(), rule.version(), calculatedAt);
    }

    /** 分页查询本人行程；所有筛选都是可选的 */
    public List<TripRow> list(long userId, String mode, String keyword,
                              LocalDateTime from, LocalDateTime to, int page, int size) {
        StringBuilder sql = new StringBuilder("SELECT " + COLS + " FROM t_trip WHERE user_id = ?");
        List<Object> args = new ArrayList<>();
        args.add(userId);

        if (mode != null && !mode.isBlank() && !"ALL".equals(mode)) {
            sql.append(" AND mode = ?");
            args.add(mode);
        }
        if (keyword != null && !keyword.isBlank()) {
            sql.append(" AND (start_place LIKE ? OR end_place LIKE ? OR trip_id LIKE ?)");
            String like = "%" + keyword.trim() + "%";
            args.add(like);
            args.add(like);
            args.add(like);
        }
        if (from != null) {
            sql.append(" AND start_time >= ?");
            args.add(from);
        }
        if (to != null) {
            sql.append(" AND start_time <= ?");
            args.add(to);
        }
        sql.append(" ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?");
        args.add(size);
        args.add((page - 1) * size);

        return jdbc.query(sql.toString(), ROW, args.toArray());
    }

    public long count(long userId, String mode, String keyword, LocalDateTime from, LocalDateTime to) {
        StringBuilder sql = new StringBuilder("SELECT COUNT(*) FROM t_trip WHERE user_id = ?");
        List<Object> args = new ArrayList<>();
        args.add(userId);

        if (mode != null && !mode.isBlank() && !"ALL".equals(mode)) {
            sql.append(" AND mode = ?");
            args.add(mode);
        }
        if (keyword != null && !keyword.isBlank()) {
            sql.append(" AND (start_place LIKE ? OR end_place LIKE ? OR trip_id LIKE ?)");
            String like = "%" + keyword.trim() + "%";
            args.add(like);
            args.add(like);
            args.add(like);
        }
        if (from != null) {
            sql.append(" AND start_time >= ?");
            args.add(from);
        }
        if (to != null) {
            sql.append(" AND start_time <= ?");
            args.add(to);
        }
        Long n = jdbc.queryForObject(sql.toString(), Long.class, args.toArray());
        return n == null ? 0 : n;
    }
}
