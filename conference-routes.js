import express from "express";
import { v4 as uuid } from "uuid";
import { pool } from "./db.js";
import { authMiddleware } from "./auth.js";
import {
  STAND_QR_IS_PERSISTENT,
  STAND_QR_TTL_SECONDS,
  getAccessForUser,
  getDestinationForAccess,
  getEntriesForEvent,
  getEventBySlug,
  getOptionalAuthUser,
  getStandQrExpiryDate,
  isValidEmail,
  pickWinnerByEntries,
  shouldUseZeroWeightFullCompletionRule,
  toSafeCode,
} from "./conference/service.js";
import { buildEntriesCsv } from "./conference/exporters.js";

export const conferenceRouter = express.Router();

const asyncHandler =
  (fn) =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

conferenceRouter.get(
  "/conference/events/active",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      `
      SELECT e.id, e.slug, e.name, e.description, e.starts_at, e.ends_at, e.is_active
      FROM events e
      WHERE e.is_active = true
        AND e.starts_at <= now()
        AND e.ends_at >= now()
      ORDER BY e.name ASC
      `
    );

    const events = await Promise.all(
      rows.map(async (row) => {
        const access = await getAccessForUser(row.id, req.user.id);
        const role = access.is_admin
          ? "conference_admin"
          : access.is_stand_staff
            ? "stand_staff"
            : "attendee";

        return {
          slug: row.slug,
          name: row.name,
          description: row.description || "",
          starts_at: row.starts_at,
          ends_at: row.ends_at,
          is_active: row.is_active,
          role,
          stand_count: access.stands.length,
          stands: access.stands,
          can_access_admin: access.is_admin,
          can_opt_in: true,
        };
      })
    );

    res.json({ events });
  })
);

conferenceRouter.post(
  "/conference/events/:eventSlug/opt-in",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug, { onlyActive: true });
    if (!event) {
      return res.status(404).json({ error: "Active event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    const destination = getDestinationForAccess(access);

    res.json({
      success: true,
      event: {
        id: event.id,
        slug: event.slug,
        name: event.name,
        description: event.description || "",
        starts_at: event.starts_at,
        ends_at: event.ends_at,
      },
      access: {
        role: access.is_admin
          ? "conference_admin"
          : access.is_stand_staff
            ? "stand_staff"
            : "attendee",
        is_admin: access.is_admin,
        is_stand_staff: access.is_stand_staff,
        stands: access.stands,
      },
      destination,
    });
  })
);

conferenceRouter.post(
  "/events/:eventSlug/stands/qr/create",
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug, { onlyActive: true });
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const authenticatedUser = getOptionalAuthUser(req);
    let standCode = req.body.stand_code;
    if (typeof standCode === "string") {
      standCode = standCode.trim().toLowerCase();
    }
    let standIdsAllowed = [];

    if (authenticatedUser) {
      const access = await getAccessForUser(event.id, authenticatedUser.id);

      if (!access.is_admin && !access.is_stand_staff) {
        return res.status(403).json({ error: "Forbidden" });
      }

      if (access.is_admin) {
        if (!standCode) {
          return res.status(400).json({ error: "stand_code is required" });
        }
      } else {
        standIdsAllowed = access.stands.map((s) => s.stand_id);
        if (!standCode && access.stands.length) {
          standCode = access.stands[0].stand_code;
        }
        if (!standCode) {
          return res.status(400).json({ error: "stand_code is required" });
        }
      }
    } else {
      return res.status(401).json({ error: "No token" });
    }

    if (standCode && !/^[a-z0-9-]{2,40}$/.test(standCode)) {
      return res.status(400).json({ error: "stand_code invalido" });
    }

    const standLookup = await pool.query(
      `
      SELECT s.id AS stand_id, s.name AS stand_name, s.code AS stand_code
      FROM stands s
      WHERE s.event_id = $1 AND s.code = $2
      `,
      [event.id, standCode]
    );

    if (!standLookup.rows.length) {
      return res.status(404).json({ error: "Stand not found for event" });
    }

    const stand = standLookup.rows[0];

    if (standIdsAllowed.length && !standIdsAllowed.includes(stand.stand_id)) {
      return res.status(403).json({ error: "Forbidden for selected stand" });
    }

    await pool.query("DELETE FROM stand_qr_codes WHERE expires_at < now()");

    let token;
    let expires;

    if (STAND_QR_IS_PERSISTENT) {
      const existingQr = await pool.query(
        `
        SELECT token, expires_at
        FROM stand_qr_codes
        WHERE stand_id = $1
        ORDER BY created_at DESC
        LIMIT 1
        `,
        [stand.stand_id]
      );

      if (existingQr.rows.length) {
        token = existingQr.rows[0].token;
        expires = existingQr.rows[0].expires_at;
      }
    }

    if (!token) {
      token = uuid();
      expires = getStandQrExpiryDate();

      if (!STAND_QR_IS_PERSISTENT) {
        await pool.query("DELETE FROM stand_qr_codes WHERE stand_id = $1", [stand.stand_id]);
      }

      await pool.query(
        "INSERT INTO stand_qr_codes(token, stand_id, expires_at) VALUES ($1,$2,$3)",
        [token, stand.stand_id, expires]
      );
    }

    const frontendBase = (process.env.FRONTEND_URL || "").replace(/\/$/, "");
    const claimPath = `/stand-claim.html?token=${encodeURIComponent(token)}`;

    res.json({
      token,
      stand_code: stand.stand_code,
      stand_name: stand.stand_name,
      expires_at: STAND_QR_IS_PERSISTENT ? null : new Date(expires).toISOString(),
      ttl_seconds: STAND_QR_IS_PERSISTENT ? null : STAND_QR_TTL_SECONDS,
      qr_persistent: STAND_QR_IS_PERSISTENT,
      claim_url: frontendBase ? `${frontendBase}${claimPath}` : claimPath,
    });
  })
);

conferenceRouter.post(
  "/stands/qr/claim",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const rawToken = req.body?.token;
    const token = String(rawToken || "").trim();
    if (!token) {
      return res.status(400).json({ error: "token is required" });
    }

    const { rows } = await pool.query(
      `
      SELECT sqc.stand_id, s.event_id, s.code AS stand_code, s.name AS stand_name,
             s.is_required, s.entries_weight, s.badge_id,
             b.name AS badge_name,
             e.slug AS event_slug
      FROM stand_qr_codes sqc
      JOIN stands s ON s.id = sqc.stand_id
      LEFT JOIN badges b ON b.id = s.badge_id
      JOIN events e ON e.id = s.event_id
      WHERE sqc.token = $1
        AND sqc.expires_at > now()
        AND e.is_active = true
        AND e.starts_at <= now()
        AND e.ends_at >= now()
      ORDER BY sqc.expires_at DESC
      LIMIT 1
      `,
      [token]
    );

    if (!rows.length) {
      return res.status(400).json({
        error: "Invalid or expired stand QR",
        code: "stand_qr_invalid_or_expired",
      });
    }

    const standData = rows[0];

    const insertVisit = await pool.query(
      `
      INSERT INTO user_stand_visits(user_id, event_id, stand_id)
      VALUES ($1,$2,$3)
      ON CONFLICT (user_id, event_id, stand_id) DO NOTHING
      RETURNING id
      `,
      [req.user.id, standData.event_id, standData.stand_id]
    );

    let badgeAwarded = false;
    let badgeAlreadyOwned = false;

    if (standData.badge_id) {
      const badgeResult = await pool.query(
        "SELECT id, is_permanent FROM badges WHERE id = $1",
        [standData.badge_id]
      );

      if (badgeResult.rows.length) {
        const existingBadge = await pool.query(
          "SELECT id FROM user_badges WHERE badge_id = $1 AND user_id = $2",
          [standData.badge_id, req.user.id]
        );

        if (!existingBadge.rows.length) {
          let expiresAt = null;
          if (!badgeResult.rows[0].is_permanent) {
            expiresAt = new Date();
            expiresAt.setMonth(expiresAt.getMonth() + 3);
          }

          await pool.query(
            "INSERT INTO user_badges(user_id, badge_id, expires_at) VALUES ($1,$2,$3)",
            [req.user.id, standData.badge_id, expiresAt]
          );
          badgeAwarded = true;
        } else {
          badgeAlreadyOwned = true;
        }
      }
    }

    if (!insertVisit.rows.length) {
      return res.json({
        success: true,
        already_registered: true,
        stand_name: standData.stand_name,
        stand_code: standData.stand_code,
        event_slug: standData.event_slug,
        badge_name: standData.badge_name || null,
        badge_claimed: false,
        badge_awarded: badgeAwarded,
        badge_already_owned: badgeAlreadyOwned,
      });
    }

    res.json({
      success: true,
      already_registered: false,
      stand_name: standData.stand_name,
      stand_code: standData.stand_code,
      event_slug: standData.event_slug,
      badge_name: standData.badge_name || null,
      badge_claimed: badgeAwarded,
      is_required: standData.is_required,
      entries_weight: standData.entries_weight,
      badge_awarded: badgeAwarded,
      badge_already_owned: badgeAlreadyOwned,
    });
  })
);

conferenceRouter.get(
  "/events/:eventSlug/progress",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const { rows } = await pool.query(
      `
      SELECT
        s.id,
        s.code,
        s.name,
        s.is_required,
        s.entries_weight,
        CASE WHEN usv.id IS NOT NULL THEN true ELSE false END AS visited,
        usv.scanned_at
      FROM stands s
      LEFT JOIN user_stand_visits usv
        ON usv.stand_id = s.id
        AND usv.user_id = $2
        AND usv.event_id = s.event_id
      WHERE s.event_id = $1
      ORDER BY s.is_required DESC, s.name ASC
      `,
      [event.id, req.user.id]
    );

    const requiredStands = rows.filter((stand) => stand.is_required);
    const optionalStands = rows.filter((stand) => !stand.is_required);
    const requiredTotal = requiredStands.length;
    const requiredVisited = requiredStands.filter((stand) => stand.visited).length;
    const optionalVisited = optionalStands.filter((stand) => stand.visited).length;
    const optionalEntriesEarned = optionalStands
      .filter((stand) => stand.visited)
      .reduce((acc, stand) => acc + Number(stand.entries_weight || 0), 0);

    const useZeroWeightFullCompletionRule = shouldUseZeroWeightFullCompletionRule(event, rows);
    const allStandsVisited = rows.length > 0 && rows.every((stand) => stand.visited);
    const eligibleForRaffle = useZeroWeightFullCompletionRule
      ? allStandsVisited
      : requiredTotal === 0 || requiredVisited === requiredTotal;
    const raffleEntries = useZeroWeightFullCompletionRule
      ? (eligibleForRaffle ? 1 : 0)
      : (eligibleForRaffle ? 1 + optionalEntriesEarned : 0);

    res.json({
      event,
      summary: {
        required_total: requiredTotal,
        required_visited: requiredVisited,
        optional_total: optionalStands.length,
        optional_visited: optionalVisited,
        optional_entries_earned: optionalEntriesEarned,
        zero_weight_full_completion_mode: useZeroWeightFullCompletionRule,
        eligible_for_raffle: eligibleForRaffle,
        raffle_entries: raffleEntries,
      },
      stands: rows,
    });
  })
);

conferenceRouter.get(
  "/events/:eventSlug/entries",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const rows = await getEntriesForEvent(event.id);
    res.json(rows);
  })
);

conferenceRouter.get(
  "/admin/events/:eventSlug/export/entries.csv",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const entries = await getEntriesForEvent(event.id);
    const csv = buildEntriesCsv(entries);
    const safeSlug = toSafeCode(event.slug || "event");

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${safeSlug}-raffle-entries.csv"`
    );
    res.status(200).send(csv);
  })
);

conferenceRouter.post(
  "/admin/events/:eventSlug/pick-winner",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const excludedUserIds = Array.isArray(req.body?.exclude_user_ids)
      ? req.body.exclude_user_ids.map((value) => String(value || "").trim()).filter(Boolean)
      : [];

    const entries = await getEntriesForEvent(event.id);
    const eligibleEntries = excludedUserIds.length
      ? entries.filter((entry) => !excludedUserIds.includes(String(entry.user_id)))
      : entries;

    const picked = pickWinnerByEntries(eligibleEntries);
    if (!picked) {
      return res.status(409).json({
        error: "No eligible entries available to pick a winner",
        code: "no_eligible_entries",
      });
    }

    res.json({
      success: true,
      winner: {
        user_id: picked.winner.user_id,
        email: picked.winner.email,
        username: picked.winner.username,
        display_name: picked.winner.display_name || picked.winner.username || picked.winner.email,
        required_visited: Number(picked.winner.required_visited || 0),
        required_total: Number(picked.winner.required_total || 0),
        optional_entries: Number(picked.winner.optional_entries || 0),
        raffle_entries: Number(picked.winner.raffle_entries || 0),
      },
      pool: {
        candidates: picked.candidates,
        total_weight: Number(picked.total_weight || 0),
        excluded_count: excludedUserIds.length,
      },
    });
  })
);

conferenceRouter.get(
  "/admin/events/:eventSlug/overview",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const standsResult = await pool.query(
      `
      SELECT
        s.id,
        s.code,
        s.name,
        s.is_required,
        s.entries_weight,
        s.badge_id,
        b.name AS badge_name,
        COUNT(DISTINCT sqc.id) FILTER (WHERE sqc.expires_at > now()) AS active_qr_count,
        MAX(sqc.expires_at) FILTER (WHERE sqc.expires_at > now()) AS active_qr_expires_at,
        COUNT(DISTINCT usv.user_id) AS unique_visitors
      FROM stands s
      LEFT JOIN badges b ON b.id = s.badge_id
      LEFT JOIN stand_qr_codes sqc ON sqc.stand_id = s.id
      LEFT JOIN user_stand_visits usv ON usv.stand_id = s.id AND usv.event_id = s.event_id
      WHERE s.event_id = $1
      GROUP BY s.id, s.code, s.name, s.is_required, s.entries_weight, s.badge_id, b.name
      ORDER BY s.is_required DESC, s.name ASC
      `,
      [event.id]
    );

    const staffResult = await pool.query(
      `
      SELECT
        u.id,
        u.email,
        u.username,
        cm.role,
        cm.created_at,
        s.code AS stand_code,
        s.name AS stand_name
      FROM conference_memberships cm
      JOIN users u ON u.id = cm.user_id
      LEFT JOIN stands s ON s.id = cm.stand_id
      WHERE cm.event_id = $1
        AND cm.role IN ('conference_admin', 'stand_staff')
      ORDER BY CASE WHEN cm.role = 'conference_admin' THEN 0 ELSE 1 END,
               s.name ASC NULLS FIRST, u.username ASC
      `,
      [event.id]
    );

    const entries = await getEntriesForEvent(event.id);
    const stands = standsResult.rows.map((stand) => ({
      ...stand,
      active_qr_count: Number(stand.active_qr_count || 0),
      unique_visitors: Number(stand.unique_visitors || 0),
      staff: staffResult.rows
        .filter((staffUser) => staffUser.stand_code === stand.code)
        .map((staffUser) => ({
          id: staffUser.id,
          email: staffUser.email,
          username: staffUser.username,
          role: staffUser.role,
          created_at: staffUser.created_at,
        })),
    }));

    const summary = {
      stands_total: stands.length,
      required_total: stands.filter((stand) => stand.is_required).length,
      optional_total: stands.filter((stand) => !stand.is_required).length,
      total_staff_accounts: staffResult.rows.filter((user) => user.role === "stand_staff").length,
      total_entries_users: entries.length,
    };

    res.json({
      event,
      ttl_seconds: STAND_QR_TTL_SECONDS,
      summary,
      stands,
      staff: staffResult.rows,
      entries,
    });
  })
);

conferenceRouter.patch(
  "/admin/events/:eventSlug/settings",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (req.body.zero_weight_full_completion_single_entry === undefined) {
      return res.status(400).json({
        error: "zero_weight_full_completion_single_entry is required",
      });
    }

    const nextValue = Boolean(req.body.zero_weight_full_completion_single_entry);
    const updated = await pool.query(
      `
      UPDATE events
      SET zero_weight_full_completion_single_entry = $2
      WHERE id = $1
      RETURNING id, slug, zero_weight_full_completion_single_entry
      `,
      [event.id, nextValue]
    );

    res.json({ success: true, event: updated.rows[0] });
  })
);

conferenceRouter.get(
  "/admin/events/:eventSlug/badges",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const badgesRes = await pool.query(
      `
      SELECT b.id, b.name, b.description,
             CASE WHEN s.id IS NOT NULL THEN true ELSE false END AS assigned,
             s.code AS stand_code,
             s.is_required,
             s.entries_weight
      FROM badges b
      LEFT JOIN stands s ON s.event_id = $1 AND s.badge_id = b.id
      ORDER BY b.name ASC
      `,
      [event.id]
    );

    res.json({ badges: badgesRes.rows });
  })
);

conferenceRouter.post(
  "/admin/events/:eventSlug/badge-rules",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const {
      badge_id: badgeId,
      code,
      name,
      is_required: isRequired,
      entries_weight: entriesWeight,
    } = req.body;

    if (!badgeId) {
      return res.status(400).json({ error: "badge_id is required" });
    }

    const badgeRes = await pool.query("SELECT id, name FROM badges WHERE id = $1", [badgeId]);
    if (!badgeRes.rows.length) {
      return res.status(404).json({ error: "Badge not found" });
    }

    const badge = badgeRes.rows[0];
    const finalName = String(name || badge.name).trim();
    const finalCodeBase = toSafeCode(code || finalName || badge.name);
    const finalCode = `${finalCodeBase}-${String(badge.id).slice(0, 8)}`;
    const finalIsRequired = Boolean(isRequired);
    const finalEntriesWeight = Math.max(0, Number(entriesWeight || 0));

    const result = await pool.query(
      `
      WITH updated AS (
        UPDATE stands
        SET code = $2,
            name = $3,
            is_required = $4,
            entries_weight = $5
        WHERE event_id = $1
          AND badge_id = $6
        RETURNING id, event_id, code, name, is_required, entries_weight, badge_id
      ),
      inserted AS (
        INSERT INTO stands(event_id, code, name, is_required, entries_weight, badge_id)
        SELECT $1, $2, $3, $4, $5, $6
        WHERE NOT EXISTS (SELECT 1 FROM updated)
        RETURNING id, event_id, code, name, is_required, entries_weight, badge_id
      )
      SELECT * FROM updated
      UNION ALL
      SELECT * FROM inserted
      LIMIT 1
      `,
      [event.id, finalCode, finalName, finalIsRequired, finalEntriesWeight, badge.id]
    );

    res.status(201).json({ success: true, rule: result.rows[0] });
  })
);

conferenceRouter.post(
  "/admin/events/:eventSlug/stands",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const rawCode = String(req.body.code || "").trim().toLowerCase();
    const name = String(req.body.name || "").trim();
    const isRequired = Boolean(req.body.is_required);
    const entriesWeight = Math.max(0, Number(req.body.entries_weight || 0));

    if (!name) {
      return res.status(400).json({ error: "name is required" });
    }

    if (!Number.isFinite(entriesWeight)) {
      return res.status(400).json({ error: "entries_weight invalido" });
    }

    const code = rawCode || toSafeCode(name);
    if (!/^[a-z0-9-]{2,40}$/.test(code)) {
      return res.status(400).json({ error: "code invalido" });
    }

    let badgeId = null;
    if (req.body.badge_id !== undefined && req.body.badge_id !== null && req.body.badge_id !== "") {
      badgeId = req.body.badge_id;
      const badgeRes = await pool.query("SELECT id FROM badges WHERE id = $1", [badgeId]);
      if (!badgeRes.rows.length) {
        return res.status(404).json({ error: "Badge not found" });
      }

      const badgeTaken = await pool.query(
        `
        SELECT id
        FROM stands
        WHERE event_id = $1 AND badge_id = $2
        LIMIT 1
        `,
        [event.id, badgeId]
      );

      if (badgeTaken.rows.length) {
        return res.status(409).json({ error: "Ese badge ya esta vinculado a otro stand del evento" });
      }
    }

    const duplicatedCode = await pool.query(
      `
      SELECT id
      FROM stands
      WHERE event_id = $1 AND code = $2
      LIMIT 1
      `,
      [event.id, code]
    );

    if (duplicatedCode.rows.length) {
      return res.status(409).json({ error: "Ya existe un stand con ese code en el evento" });
    }

    const created = await pool.query(
      `
      INSERT INTO stands(event_id, code, name, is_required, entries_weight, badge_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, event_id, code, name, is_required, entries_weight, badge_id
      `,
      [event.id, code, name, isRequired, entriesWeight, badgeId]
    );

    res.status(201).json({ success: true, stand: created.rows[0] });
  })
);

conferenceRouter.post(
  "/admin/events/:eventSlug/staff",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { email, stand_code: standCode } = req.body;
    if (!email || !standCode) {
      return res.status(400).json({ error: "email and stand_code are required" });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "email invalido" });
    }

    const standLookup = await pool.query(
      `
      SELECT id, code, name
      FROM stands
      WHERE event_id = $1 AND code = $2
      `,
      [event.id, standCode]
    );

    if (!standLookup.rows.length) {
      return res.status(404).json({ error: "Stand not found for event" });
    }

    const stand = standLookup.rows[0];
    const userLookup = await pool.query(
      `
      SELECT id, email, username, created_at
      FROM users
      WHERE email = $1
      `,
      [String(email).trim().toLowerCase()]
    );

    if (!userLookup.rows.length) {
      return res.status(404).json({
        error: "El usuario no existe. Debe registrarse antes de asignar permisos de stand.",
      });
    }

    const staffUser = userLookup.rows[0];
    await pool.query(
      `
      INSERT INTO conference_memberships(user_id, event_id, role, stand_id)
      VALUES ($1, $2, 'stand_staff', $3)
      ON CONFLICT (user_id, event_id, stand_id)
      WHERE role = 'stand_staff'
      DO NOTHING
      `,
      [staffUser.id, event.id, stand.id]
    );

    res.status(201).json({
      success: true,
      staff: {
        ...staffUser,
        role: "stand_staff",
        stand_code: stand.code,
        stand_name: stand.name,
      },
    });
  })
);

conferenceRouter.post(
  "/admin/events/:eventSlug/admins",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: "email is required" });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "email invalido" });
    }

    const userLookup = await pool.query(
      `
      SELECT id, email, username, created_at
      FROM users
      WHERE email = $1
      `,
      [String(email).trim().toLowerCase()]
    );

    if (!userLookup.rows.length) {
      return res.status(404).json({
        error: "El usuario no existe. Debe registrarse antes de promoverse a administrador.",
      });
    }

    const adminUser = userLookup.rows[0];
    await pool.query(
      `
      INSERT INTO conference_memberships(user_id, event_id, role, stand_id)
      VALUES ($1, $2, 'conference_admin', NULL)
      ON CONFLICT (user_id, event_id)
      WHERE role = 'conference_admin'
      DO UPDATE
      SET role = EXCLUDED.role,
          stand_id = NULL
      `,
      [adminUser.id, event.id]
    );

    res.status(201).json({
      success: true,
      admin: {
        ...adminUser,
        role: "conference_admin",
      },
    });
  })
);

conferenceRouter.patch(
  "/admin/events/:eventSlug/stands/:standCode",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const standCode = String(req.params.standCode || "").trim().toLowerCase();
    const standRes = await pool.query(
      `
      SELECT id, code, name, is_required, entries_weight, badge_id
      FROM stands
      WHERE event_id = $1 AND code = $2
      `,
      [event.id, standCode]
    );

    if (!standRes.rows.length) {
      return res.status(404).json({ error: "Stand not found for event" });
    }

    const stand = standRes.rows[0];
    const nextName = req.body.name === undefined ? stand.name : String(req.body.name || "").trim();
    if (!nextName) {
      return res.status(400).json({ error: "name invalido" });
    }

    const rawCode = req.body.code;
    const nextCode = rawCode === undefined ? stand.code : String(rawCode || "").trim().toLowerCase();

    if (!/^[a-z0-9-]{2,40}$/.test(nextCode)) {
      return res.status(400).json({ error: "code invalido" });
    }

    const duplicatedCode = await pool.query(
      `
      SELECT id
      FROM stands
      WHERE event_id = $1 AND code = $2 AND id <> $3
      LIMIT 1
      `,
      [event.id, nextCode, stand.id]
    );

    if (duplicatedCode.rows.length) {
      return res.status(409).json({ error: "Ya existe un stand con ese code en el evento" });
    }

    const nextIsRequired = req.body.is_required === undefined ? stand.is_required : Boolean(req.body.is_required);
    const rawWeight = req.body.entries_weight;
    const nextEntriesWeight =
      rawWeight === undefined ? Number(stand.entries_weight || 0) : Math.max(0, Number(rawWeight || 0));

    if (!Number.isFinite(nextEntriesWeight)) {
      return res.status(400).json({ error: "entries_weight invalido" });
    }

    let nextBadgeId = stand.badge_id;
    if (req.body.badge_id !== undefined) {
      const badgeId = req.body.badge_id;
      if (!badgeId) {
        nextBadgeId = null;
      } else {
        const badgeRes = await pool.query("SELECT id FROM badges WHERE id = $1", [badgeId]);
        if (!badgeRes.rows.length) {
          return res.status(404).json({ error: "Badge not found" });
        }

        const duplicated = await pool.query(
          `
          SELECT id
          FROM stands
          WHERE event_id = $1 AND badge_id = $2 AND id <> $3
          LIMIT 1
          `,
          [event.id, badgeId, stand.id]
        );

        if (duplicated.rows.length) {
          return res.status(409).json({ error: "Ese badge ya esta vinculado a otro stand del evento" });
        }

        nextBadgeId = badgeId;
      }
    }

    const updatedRes = await pool.query(
      `
      UPDATE stands
      SET code = $2,
          name = $3,
          is_required = $4,
          entries_weight = $5,
          badge_id = $6
      WHERE id = $1
      RETURNING id, code, name, is_required, entries_weight, badge_id
      `,
      [stand.id, nextCode, nextName, nextIsRequired, nextEntriesWeight, nextBadgeId]
    );

    res.json({ success: true, stand: updatedRes.rows[0] });
  })
);

conferenceRouter.delete(
  "/admin/events/:eventSlug/stands/:standCode",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const standCode = String(req.params.standCode || "").trim().toLowerCase();
    const standRes = await pool.query(
      `
      SELECT id, code, name
      FROM stands
      WHERE event_id = $1 AND code = $2
      `,
      [event.id, standCode]
    );

    if (!standRes.rows.length) {
      return res.status(404).json({ error: "Stand not found for event" });
    }

    const stand = standRes.rows[0];

    await pool.query("BEGIN");
    try {
      await pool.query("DELETE FROM stand_qr_codes WHERE stand_id = $1", [stand.id]);
      await pool.query("DELETE FROM conference_memberships WHERE event_id = $1 AND stand_id = $2", [
        event.id,
        stand.id,
      ]);
      await pool.query("DELETE FROM user_stand_visits WHERE event_id = $1 AND stand_id = $2", [
        event.id,
        stand.id,
      ]);
      await pool.query("DELETE FROM stands WHERE id = $1", [stand.id]);
      await pool.query("COMMIT");
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }

    res.json({
      success: true,
      removed_stand: {
        id: stand.id,
        code: stand.code,
        name: stand.name,
      },
    });
  })
);

conferenceRouter.post(
  "/admin/events/:eventSlug/stands/:standCode/staff",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const standCode = String(req.params.standCode || "").trim().toLowerCase();
    const { email } = req.body;
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "email invalido" });
    }

    const standRes = await pool.query(
      `
      SELECT id, code, name
      FROM stands
      WHERE event_id = $1 AND code = $2
      `,
      [event.id, standCode]
    );

    if (!standRes.rows.length) {
      return res.status(404).json({ error: "Stand not found for event" });
    }

    const userRes = await pool.query(
      `
      SELECT id, email, username
      FROM users
      WHERE email = $1
      `,
      [String(email).trim().toLowerCase()]
    );

    if (!userRes.rows.length) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }

    const stand = standRes.rows[0];
    const staffUser = userRes.rows[0];
    await pool.query(
      `
      INSERT INTO conference_memberships(user_id, event_id, role, stand_id)
      VALUES ($1, $2, 'stand_staff', $3)
      ON CONFLICT (user_id, event_id, stand_id)
      WHERE role = 'stand_staff'
      DO NOTHING
      `,
      [staffUser.id, event.id, stand.id]
    );

    res.status(201).json({
      success: true,
      staff: {
        id: staffUser.id,
        email: staffUser.email,
        username: staffUser.username,
        stand_code: stand.code,
        stand_name: stand.name,
      },
    });
  })
);

conferenceRouter.delete(
  "/admin/events/:eventSlug/stands/:standCode/staff",
  authMiddleware,
  asyncHandler(async (req, res) => {
    const event = await getEventBySlug(req.params.eventSlug);
    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    const access = await getAccessForUser(event.id, req.user.id);
    if (!access.is_admin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const standCode = String(req.params.standCode || "").trim().toLowerCase();
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "email invalido" });
    }

    const standRes = await pool.query(
      `
      SELECT id
      FROM stands
      WHERE event_id = $1 AND code = $2
      `,
      [event.id, standCode]
    );

    if (!standRes.rows.length) {
      return res.status(404).json({ error: "Stand not found for event" });
    }

    const userRes = await pool.query(
      `
      SELECT id
      FROM users
      WHERE email = $1
      `,
      [email]
    );

    if (!userRes.rows.length) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }

    await pool.query(
      `
      DELETE FROM conference_memberships
      WHERE user_id = $1
        AND event_id = $2
        AND role = 'stand_staff'
        AND stand_id = $3
      `,
      [userRes.rows[0].id, event.id, standRes.rows[0].id]
    );

    res.json({ success: true });
  })
);
