// The only module that writes SQL. Parameters are positional (`$1` with an array), and a
// parameter that may be null needs a cast (`$1::bigint`). Multi-step writes are one SQL
// statement (a CTE), not a transaction.
import { getStore } from "../primitives/database.js";

/**
 * A project stage as everything above this tier reads it: the execution row joined to its
 * definition, with the definition's columns under the names project_stages carried before the
 * flow-templates migration split them. `seq` is the phase; `position` is the order within it.
 */
const STAGE_COLUMNS = `
  ps.*, fp.project_id, fs.area_id, fs.title, fp.seq, fs.seq as position,
  fs.input_keys as inputs, fs.output_keys as outputs, fs.input_note, fs.output_note,
  fs.estimated_days, fp.id as phase_id, fp.name as phase_name, a.name as area_name`;
const STAGE_FROM = `
  project_stages ps
  join flow_stages fs on fs.id = ps.flow_stage_id
  join flow_phases fp on fp.id = fs.phase_id
  join areas a on a.id = fs.area_id`;

/**
 * `empty`: whether no live file lies anywhere beneath the folder, subfolders included, so a tree
 * of nothing but folders reads as empty. Expects alias `f`.
 */
const FOLDER_EMPTY = `not exists (
  with recursive below as (
    select f.id
    union all
    select c.id from folders c join below b on c.parent_id = b.id where c.deleted_at is null
  )
  select 1 from files fi where fi.folder_id in (select id from below) and fi.deleted_at is null
) as empty`;

/**
 * `project`: the live project whose folder is `f`, or null, as {id, key, title, closedAt,
 * archivedAt, filesExpireAt}. `filesExpireAt` is retention counted from the close or archive,
 * as expireFiles() counts it, and null while the project is open. Expects alias `f`.
 */
const FOLDER_PROJECT = `(select json_build_object(
    'id', p.id, 'key', p.key, 'title', p.title,
    'closedAt', p.closed_at, 'archivedAt', p.archived_at,
    'filesExpireAt', coalesce(p.closed_at, p.archived_at)
                     + (select make_interval(months => months) from file_retention))
   from projects p
  where p.folder_id = f.id and p.deleted_at is null) as project`;

/** `links`: how many share links on the folder still work. Expects alias `f`. */
const FOLDER_LINKS = `(select count(*)::int from access_tokens t
   where t.folder_id = f.id and t.revoked_at is null and t.expires_at > current_timestamp) as links`;

/** A project whose work still counts: not closed, archived or deleted. Expects alias `p`. */
const LIVE_PROJECT = "p.deleted_at is null and p.closed_at is null and p.archived_at is null";

/**
 * A CTE (named `name`, `logged` by default) of a finance write: one `logs` row per row of CTE
 * `source` (`changed` by default), in the same statement as the change, so a write and its trail
 * cannot part (DATAMODEL §5.6). `actor` is the placeholder holding the actor's id and `before` the
 * SQL for `before_data`, over alias `c`. An action missing from the catalogue leaves `action_id`
 * null, which fails the whole statement.
 */
const loggedChange = (action, table, actor, before = "null", { source = "changed", name = "logged" } = {}) => `${name} as (
    insert into logs (user_id, action_id, area_id, target_table, target_id, before_data, after_data)
    select ${actor}::bigint, (select id from actions where code = '${action}'),
           (select primary_area_id from users where id = ${actor}::bigint),
           '${table}', c.id, ${before}, to_jsonb(c)
      from ${source} c
  )`;

/** `before_data` for rows of `table` updated in the same statement: the snapshot the statement started from. */
const beforeRow = (table) => `(select to_jsonb(b) from ${table} b where b.id = c.id)`;

/** The finance columns of a quote or invoice list: its project and its provider. Expects alias `x`. */
const FINANCE_JOINS = `
  join projects p on p.id = x.project_id and p.deleted_at is null
  left join providers pr on pr.id = x.provider_id`;
const FINANCE_COLUMNS = "x.*, p.key as project_key, p.title as project_title, pr.name as provider_name";

/** An invoice with its oficio's folio and what outgoing payments have covered. Expects alias `x`. */
const INVOICE_COLUMNS = `${FINANCE_COLUMNS}, o.folio as oficio_folio,
  (select coalesce(sum(pm.amount), 0) from payments pm
    where pm.invoice_id = x.id and pm.deleted_at is null) as paid_amount`;
const INVOICE_JOINS = `${FINANCE_JOINS}
  left join oficios o on o.id = x.oficio_id`;

/** An oficio with its project, its invoices, their total and what incoming payments have covered. Expects alias `o`. */
const OFICIO_SELECT = `select o.*, p.key as project_key, p.title as project_title,
    coalesce((select json_agg(json_build_object('id', i.id, 'invoiceFolio', i.invoice_folio,
                                                'amount', i.amount) order by i.id)
                from invoices i where i.oficio_id = o.id and i.deleted_at is null), '[]'::json) as invoices,
    (select coalesce(sum(i.amount), 0) from invoices i
      where i.oficio_id = o.id and i.deleted_at is null) as invoices_total,
    (select coalesce(sum(pm.amount), 0) from payments pm
      where pm.oficio_id = o.id and pm.deleted_at is null) as paid_amount
  from oficios o
  join projects p on p.id = o.project_id and p.deleted_at is null`;

/** A payment with its project and what it pays. Expects alias `x`. */
const PAYMENT_SELECT = `select x.*, p.key as project_key, p.title as project_title,
    pr.name as provider_name, o.folio as oficio_folio, i.invoice_folio
  from payments x
  join projects p on p.id = x.project_id and p.deleted_at is null
  left join providers pr on pr.id = x.provider_id
  left join oficios o on o.id = x.oficio_id
  left join invoices i on i.id = x.invoice_id`;

/** A referenced receipt with its project. Expects alias `x`. */
const RECEIPT_SELECT = `select x.*, p.key as project_key, p.title as project_title
  from receipts x
  join projects p on p.id = x.project_id and p.deleted_at is null`;
/**
 * The CTEs `stats` and `flagged`: each project matching `where` (SQL over alias `p`, live ones
 * only) with its invoice and quote counts and its finance `flags` (DATAMODEL §2.20). A project
 * marked `no_finance`, or that finance marked complete, never has a flag. The finance list and the
 * digest read the same flags from here. Each count is a correlated subquery
 * on an indexed `project_id`.
 */
const financeStanding = (where) => `stats as (
         select p.id, p.key, p.title, p.requester, p.has_cost, p.no_finance, p.closed_at, p.archived_at,
                p.finance_completed_at, p.expected_invoice_count as expected,
                (select count(*)::int from invoices i
                  where i.project_id = p.id and i.deleted_at is null) as uploaded,
                (select coalesce(sum(i.amount), 0) from invoices i
                  where i.project_id = p.id and i.deleted_at is null) as invoiced,
                (select count(*)::int from quotes q
                  where q.project_id = p.id and q.deleted_at is null) as quotes,
                (select count(*)::int from oficios o
                  where o.project_id = p.id and o.deleted_at is null) as oficios,
                (select count(*)::int from payments pm
                  where pm.project_id = p.id and pm.deleted_at is null) as payments,
                (select count(*)::int from receipts r
                  where r.project_id = p.id and r.deleted_at is null) as receipts,
                (select count(*)::int from (
                   select 1 from quotes x where x.project_id = p.id and x.deleted_at is null and x.correction_requested_at is not null
                   union all
                   select 1 from invoices x where x.project_id = p.id and x.deleted_at is null and x.correction_requested_at is not null
                   union all
                   select 1 from oficios x where x.project_id = p.id and x.deleted_at is null and x.correction_requested_at is not null
                   union all
                   select 1 from payments x where x.project_id = p.id and x.deleted_at is null and x.correction_requested_at is not null
                   union all
                   select 1 from receipts x where x.project_id = p.id and x.deleted_at is null and x.correction_requested_at is not null
                 ) c) as corrections,
                exists (select 1 from invoices i
                         where i.project_id = p.id and i.deleted_at is null and i.oficio_id is null) as unsent,
                exists (select 1 from payments pm
                         where pm.project_id = p.id and pm.deleted_at is null
                           and pm.tracking_folio is null) as no_folio,
                (p.closed_at is not null or exists (
                   select 1 from flow_phases fp
                     join flow_stages fs on fs.phase_id = fp.id
                     join project_stages ps on ps.flow_stage_id = fs.id
                    where fp.project_id = p.id
                      and (ps.delivered_at is not null or ps.status = 'done'))) as delivered
           from projects p
          where p.deleted_at is null and (${where})
       ),
       flagged as (
         select s.*,
                greatest(coalesce(s.expected, 0) - s.uploaded, 0) as missing,
                case when s.no_finance or s.finance_completed_at is not null then '{}'::text[]
                else array_remove(array[
                  case when s.expected > s.uploaded then 'missing_invoices' end,
                  case when s.has_cost and s.quotes = 0 then 'costed_no_quote' end,
                  case when s.has_cost and s.delivered and s.uploaded = 0 then 'delivered_no_invoice' end,
                  case when s.unsent then 'invoice_not_in_oficio' end,
                  case when s.no_folio then 'payment_no_folio' end,
                  case when s.corrections > 0 then 'correction_requested' end,
                  case when s.quotes + s.uploaded + s.oficios + s.payments + s.receipts = 0
                       then 'no_finance_records' end
                ], null) end as flags
           from stats s
       )`;

/**
 * A costed project whose dates touch a semester-closure window (RF-CAL-03): marked, never
 * blocked. Undated ends fall back to its creation and today. Expects alias `p`.
 */
const IN_CLOSURE = `(p.has_cost and exists (
  select 1 from period_closures pc
   where daterange(pc.starts_on, pc.ends_on, '[]') && daterange(
     least(coalesce(p.starts_on, p.created_at::date), coalesce(p.due_on, current_date)),
     greatest(coalesce(p.starts_on, p.created_at::date), coalesce(p.due_on, current_date)), '[]')))`;

/**
 * The CTEs a calendar read starts from, after `with recursive`: the areas `$3` belongs to and
 * everything below them, the people in those areas, and each occurrence in the days `$1`..`$2`.
 */
const CALENDAR_SCOPE = `
  viewer_areas as (
      select area_id as id from area_members where user_id = $3::bigint
    union
      select h.child_area_id from viewer_areas v join area_hierarchy h on h.parent_area_id = v.id
  ),
  viewer_people as (select user_id from area_members where area_id in (select id from viewer_areas)),
  occurrences as (
    select * from calendar_occurrences(
      $1::date::timestamp at time zone 'America/Mexico_City',
      ($2::date + 1)::timestamp at time zone 'America/Mexico_City')
  )`;

const CLOSURE_COLUMNS = `id, name, to_char(starts_on, 'YYYY-MM-DD') as starts_on,
  to_char(ends_on, 'YYYY-MM-DD') as ends_on, created_at`;

/** Events an admin edits by hand: of type festivo or general and with no participants. */
const GLOBAL_EVENT_FROM = `events e join event_types et on et.id = e.event_type_id
  and et.code in ('festivo', 'general')
  and not exists (select 1 from event_participants ep where ep.event_id = e.id)`;
const GLOBAL_EVENT_COLUMNS = `e.id, et.code as type, e.title, e.description, e.all_day, e.starts_at,
  e.ends_at, e.rule, e.recurrence_until, e.created_at`;

/** A vehicle booking with the names the calendar and the form show (RF-CAL-04). */
const VEHICLE_BOOKING_FROM = `vehicle_bookings vb
  join vehicles v on v.id = vb.vehicle_id
  join users bu on bu.id = vb.booked_by
  left join projects bp on bp.id = vb.project_id`;
const VEHICLE_BOOKING_COLUMNS = `vb.id, vb.vehicle_id, v.name as vehicle_name, vb.event_id, vb.kind,
  vb.destination, vb.project_id, bp.key as project_key, bp.title as project_title, vb.notes,
  vb.starts_at, vb.ends_at, vb.booked_by, bu.full_name as booked_by_name, vb.created_at`;

/**
 * The days of a type a person's authorised absences took in the cycle `$2` to `$3`. Expects aliases
 * `u` (users) and `t` (absence_types).
 */
const CONSUMED_IN_CYCLE = `coalesce((
  select sum(greatest(1, ceil(extract(epoch from (e.ends_at - e.starts_at)) / 86400)))
    from absences a
    join events e on e.id = a.event_id
    join event_participants ep on ep.event_id = e.id and ep.user_id = u.id
   where a.absence_type_id = t.id and a.status in ('approved', 'taken') and e.all_day
     and e.starts_at >= $2::date and e.starts_at < $3::date + 1), 0)`;

class Query {
  async #rows(sql, params) {
    const result = await getStore().query(sql, { params, objectRows: true });
    return result.rows ?? [];
  }

  /**
   * Normalises an array parameter. postgrejs serialises an empty array as '' and
   * Postgres rejects that with 22P02, so an empty set becomes null and the SQL
   * coalesces it back to '{}'.
   *
   * @param {Array} ids
   */
  #idArray(ids) {
    return ids.length ? ids : null;
  }

  async ping() {
    const [row] = await this.#rows("select 1 as ok");
    return row?.ok === 1;
  }

  /**
   * One live user with the role name joined in: everything a session token needs, in a
   * single round trip.
   *
   * @param {string} email
   * @returns {Promise<object | null>}
   */
  async getAuthUserByEmail(email) {
    const [row] = await this.#rows(
      `select u.id,
              u.email,
              u.full_name,
              u.password_hash,
              u.role_id,
              u.primary_area_id,
              u.token_version,
              r.name as role_name
         from users u
         join roles r on r.id = u.role_id
        where u.email = $1
          and u.deleted_at is null`,
      [email],
    );
    return row ?? null;
  }

  /**
   * Sets a live user's password hash.
   *
   * @returns {Promise<number | null>} The user id, or null when no live row matched.
   */
  async setPasswordHash(userId, passwordHash) {
    const [row] = await this.#rows(
      `update users
          set password_hash = $2
        where id = $1
          and deleted_at is null
        returning id`,
      [userId, passwordHash],
    );
    return row?.id ?? null;
  }

  /**
   * Same columns as getAuthUserByEmail, keyed by id. The invite flow uses it to re-read
   * `password_hash` and `deleted_at` live.
   *
   * @returns {Promise<object | null>}
   */
  async getAuthUserById(userId) {
    const [row] = await this.#rows(
      `select u.id,
              u.email,
              u.full_name,
              u.password_hash,
              u.role_id,
              u.primary_area_id,
              u.token_version,
              r.name as role_name
         from users u
         join roles r on r.id = u.role_id
        where u.id = $1
          and u.deleted_at is null`,
      [userId],
    );
    return row ?? null;
  }

  /**
   * The permission codes granted to a role.
   *
   * @returns {Promise<string[]>}
   */
  async getRolePermissionCodes(roleId) {
    const rows = await this.#rows(
      `select p.code
         from role_permissions rp
         join permissions p on p.id = rp.permission_id
        where rp.role_id = $1
        order by p.code`,
      [roleId],
    );
    return rows.map((row) => row.code);
  }

  /**
   * Creates a user and, when an area is given, their `area_members` row, in one
   * data-modifying CTE. Writes no password hash: the account is reached through the
   * invite flow.
   *
   * @returns {Promise<object>} The new user row.
   */
  async createUser({
    email,
    fullName,
    roleId,
    contractTypeId,
    primaryAreaId = null,
    birthday = null,
    isAreaLeader = false,
  }) {
    const [row] = await this.#rows(
      `with created as (
         insert into users (email, full_name, role_id, contract_type_id,
                            primary_area_id, birthday)
         values ($1, $2, $3, $4, $5::bigint, $6::date)
         returning id, email, full_name, password_hash, role_id, primary_area_id
       ),
       membership as (
         insert into area_members (user_id, area_id, is_area_leader)
         select created.id, $5::bigint, $7::boolean
           from created
          where $5::bigint is not null
       )
       select c.id,
              c.email,
              c.full_name,
              c.password_hash,
              c.role_id,
              c.primary_area_id,
              r.name as role_name
         from created c
         join roles r on r.id = c.role_id`,
      [
        email,
        fullName,
        roleId,
        contractTypeId,
        primaryAreaId,
        birthday,
        isAreaLeader,
      ],
    );
    return row;
  }
  /**
   * One live user, every column.
   *
   * @returns {Promise<object | null>}
   */
  async getUser(userId) {
    const [row] = await this.#rows(
      `select * from users where id = $1 and deleted_at is null`,
      [userId],
    );
    return row ?? null;
  }

  /**
   * A page of users with their role name, newest filters applied. One statement serves
   * every combination: a null filter parameter disables its own predicate.
   *
   * @param {object} [options]
   * @param {number|null} [options.areaId] Restrict to members of this area.
   * @param {number|null} [options.roleId]
   * @param {boolean} [options.includeDeleted] Soft-deleted rows are excluded by default.
   * @param {number} [options.limit]
   * @param {number} [options.offset]
   * @returns {Promise<object[]>}
   */
  async listUsers({
    areaId = null,
    roleId = null,
    includeDeleted = false,
    limit = 50,
    offset = 0,
  } = {}) {
    return this.#rows(
      `select u.*, r.name as role_name
         from users u
         join roles r on r.id = u.role_id
        where ($1::boolean or u.deleted_at is null)
          and ($2::bigint is null or u.role_id = $2::bigint)
          and ($3::bigint is null or exists (
                select 1 from area_members m
                 where m.user_id = u.id and m.area_id = $3::bigint))
        order by u.full_name, u.id
        limit $4 offset $5`,
      [includeDeleted, roleId, areaId, limit, offset],
    );
  }

  /**
   * How many rows listUsers() would return without its page window.
   *
   * @returns {Promise<number>}
   */
  async countUsers({
    areaId = null,
    roleId = null,
    includeDeleted = false,
  } = {}) {
    const [row] = await this.#rows(
      `select count(*)::int as total
         from users u
        where ($1::boolean or u.deleted_at is null)
          and ($2::bigint is null or u.role_id = $2::bigint)
          and ($3::bigint is null or exists (
                select 1 from area_members m
                 where m.user_id = u.id and m.area_id = $3::bigint))`,
      [includeDeleted, roleId, areaId],
    );
    return row?.total ?? 0;
  }

  /**
   * Updates every column in one statement. The caller passes merged values — a partial
   * update would mean building SQL by concatenation.
   *
   * @returns {Promise<object | null>}
   */
  async updateUser(
    userId,
    { fullName, contractTypeId, primaryAreaId, birthday, email, scheduleId },
  ) {
    const [row] = await this.#rows(
      `update users
          set full_name        = $2,
              contract_type_id = $3,
              primary_area_id  = $4::bigint,
              birthday         = $5::date,
              email            = $6,
              schedule_id      = $7::bigint
        where id = $1 and deleted_at is null
        returning *`,
      [
        userId,
        fullName,
        contractTypeId,
        primaryAreaId,
        birthday,
        email,
        scheduleId,
      ],
    );
    return row ?? null;
  }

  /**
   * Gives a live account another role. authenticate() reads the permissions from the role on
   * every request, so the change applies from the next call without ending the session.
   *
   * @returns {Promise<object | null>} The updated row, or null when there is no live account.
   */
  async setUserRole(userId, roleId) {
    const [row] = await this.#rows(
      `update users set role_id = $2
        where id = $1 and deleted_at is null
        returning *`,
      [userId, roleId],
    );
    return row ?? null;
  }

  /**
   * Soft-deletes an account and revokes its outstanding sessions in the same statement.
   *
   * @returns {Promise<object | null>} The deleted row, or null if it was already gone.
   */
  async deleteUser(userId) {
    const [row] = await this.#rows(
      `update users
          set deleted_at = now(),
              token_version = token_version + 1
        where id = $1 and deleted_at is null
        returning *`,
      [userId],
    );
    return row ?? null;
  }

  /**
   * Stores a profile picture and its type, or clears both when `data` is null.
   *
   * @param {number} userId
   * @param {{ data: Buffer | null, mime: string | null }} picture
   * @returns {Promise<object | null>} The updated row, or null if no live user matched.
   */
  async updateProfilePicture(userId, { data, mime }) {
    const [row] = await this.#rows(
      `update users
          set profile_picture = $2,
              profile_picture_mime = $3
        where id = $1 and deleted_at is null
        returning id`,
      [userId, data, mime],
    );
    return row ?? null;
  }
  /**
   * The stored picture and its type, or null when there is none.
   *
   * @returns {Promise<{ data: Buffer, mime: string } | null>}
   */
  async getUserProfilePicture(userId) {
    const [row] = await this.#rows(
      `select profile_picture, profile_picture_mime
         from users where id = $1 and deleted_at is null`,
      [userId],
    );
    if (!row?.profile_picture) return null;
    return { data: row.profile_picture, mime: row.profile_picture_mime };
  }

  /**
   * Searches live users on either name or address, case-insensitively.
   *
   * @param {string} query Matched as a substring.
   * @param {number} [length] Maximum rows.
   * @returns {Promise<object[]>} id, email and full_name only.
   */
  async searchUsersByEmailOrFullName(query, length = 50) {
    const rows = await this.#rows(
      `select id, email, full_name from users
        where (lower(email) like lower($1) or lower(full_name) like lower($1))
          and deleted_at is null
        order by full_name
        limit $2`,
      [`%${query}%`, length],
    );
    return rows;
  }

  /**
   * Looks a contract type up by id or by name, for scripts/createAdmin.js — an operator
   * recovering a lockout knows the name, not the sequence id.
   *
   * @param {string | number} ref
   */
  async findContractType(ref) {
    return this.#findCatalog(
      `select id, name from contract_types
        where ($1::bigint is not null and id = $1::bigint)
           or ($1::bigint is null and lower(name) = lower($2))
        order by id
        limit 1`,
      ref,
    );
  }

  async findArea(ref) {
    return this.#findCatalog(
      `select id, name from areas
        where ($1::bigint is not null and id = $1::bigint)
           or ($1::bigint is null and lower(name) = lower($2) and is_active)
        order by id
        limit 1`,
      ref,
    );
  }

  async #findCatalog(sql, ref) {
    const n = Number(ref);
    const id = Number.isInteger(n) && n > 0 ? n : null;
    const [row] = await this.#rows(sql, [id, String(ref)]);
    return row ?? null;
  }

  /** The active catalogue, for a form that has to name one. Ordered for a <select>. */
  async getContractTypes() {
    return this.#rows("select id, name from contract_types where is_active order by name");
  }

  /**
   * Inserts a contract scheme, or reactivates a deactivated one of the same name. Raises the
   * unique violation when an active one already has the name (uq_contract_types_name).
   */
  async createContractType(name) {
    const [revived] = await this.#rows(
      `update contract_types set is_active = true
        where name = $1 and not is_active
        returning id, name`,
      [name],
    );
    if (revived) return revived;
    const [row] = await this.#rows(
      "insert into contract_types (name) values ($1) returning id, name",
      [name],
    );
    return row;
  }

  /** Takes a contract scheme out of the pickers. Null when no active one has that id. */
  async deactivateContractType(id) {
    const [row] = await this.#rows(
      `update contract_types set is_active = false
        where id = $1 and is_active
        returning id, name`,
      [id],
    );
    return row ?? null;
  }

  /** The author's own notes about one person, newest first. Never another author's (§2.24). */
  async listStaffNotes(authorId, subjectId) {
    return this.#rows(
      `select id, subject_id, body, created_at, updated_at
         from staff_notes
        where author_id = $1 and subject_id = $2
        order by created_at desc, id desc`,
      [authorId, subjectId],
    );
  }

  /** How many notes the author keeps on each person, for the counts in «Empleados». */
  async countStaffNotes(authorId) {
    return this.#rows(
      `select subject_id, count(*)::int as count
         from staff_notes
        where author_id = $1
        group by subject_id`,
      [authorId],
    );
  }

  async createStaffNote(authorId, subjectId, body) {
    const [row] = await this.#rows(
      `insert into staff_notes (author_id, subject_id, body)
       values ($1, $2, $3)
       returning id, subject_id, body, created_at, updated_at`,
      [authorId, subjectId, body],
    );
    return row;
  }

  /** Rewrites a note. Null when the note is not the author's, so another's reads as missing. */
  async updateStaffNote(authorId, noteId, body) {
    const [row] = await this.#rows(
      `update staff_notes set body = $3, updated_at = current_timestamp
        where id = $2 and author_id = $1
        returning id, subject_id, body, created_at, updated_at`,
      [authorId, noteId, body],
    );
    return row ?? null;
  }

  /** Deletes a note. Null when the note is not the author's. */
  async deleteStaffNote(authorId, noteId) {
    const [row] = await this.#rows(
      "delete from staff_notes where id = $2 and author_id = $1 returning id, subject_id",
      [authorId, noteId],
    );
    return row ?? null;
  }

  /** The fallback contract type when none was named; `contract_type_id` is NOT NULL. */
  async firstContractType() {
    const [row] = await this.#rows(
      "select id, name from contract_types where is_active order by id limit 1",
    );
    return row ?? null;
  }

  async getRoleIdByName(name) {
    const [row] = await this.#rows("select id from roles where name = $1", [
      name,
    ]);
    return row?.id ?? null;
  }

  /** Counts live users holding a role, by role name. Used by scripts/createAdmin.js. */
  async countLiveUsersWithRole(roleName) {
    const [row] = await this.#rows(
      `select count(*)::int as count
         from users u
         join roles r on r.id = u.role_id
        where r.name = $1
          and u.deleted_at is null`,
      [roleName],
    );
    return row?.count ?? 0;
  }

  /**
   * Changes a user's role and password in one statement, for the lockout recovery in
   * scripts/createAdmin.js. Deliberately not exposed over HTTP.
   */
  async promoteToRoleAndSetPassword(userId, roleId, passwordHash) {
    const [row] = await this.#rows(
      `update users
          set role_id = $2,
              password_hash = $3
        where id = $1
          and deleted_at is null
        returning id`,
      [userId, roleId, passwordHash],
    );
    return row?.id ?? null;
  }

  /**
   * The whole action catalogue. Callers cache it; codes are stable, ids are per database.
   *
   * @returns {Promise<object[]>}
   */
  async getActions() {
    const rows = await this.#rows(
      "select id, code, label from actions order by code",
    );
    return rows;
  }

  /**
   * Writes one row of the audit trail. `area_id` is resolved by a subquery inside the
   * INSERT from the actor's current `primary_area_id`, never passed in. `targetTable`
   * and `targetId` travel together or not at all (`logs_target_complete`).
   */
  async insertLog({
    userId,
    actionId,
    targetTable = null,
    targetId = null,
    beforeData = null,
    afterData = null,
  }) {
    const [row] = await this.#rows(
      `insert into logs (user_id, action_id, area_id, target_table, target_id,
                         before_data, after_data)
        values ($1::bigint,
                $2,
                (select primary_area_id from users where id = $1::bigint),
                $3::varchar, $4::bigint, $5::jsonb, $6::jsonb)
        returning id, user_id, action_id, area_id, target_table, target_id, created_at`,
      [
        userId,
        actionId,
        targetTable,
        targetId,
        beforeData === null ? null : JSON.stringify(beforeData),
        afterData === null ? null : JSON.stringify(afterData),
      ],
    );
    return row;
  }

  /** The trail for one object, newest first. Rides the partial index `idx_logs_target`. */
  async getLogsForTarget(targetTable, targetId, limit = 100) {
    const rows = await this.#rows(
      `select l.id, l.user_id, u.full_name as user_full_name, a.code as action_code,
              l.area_id, ar.name as area_name,
              l.target_table, l.target_id, l.before_data, l.after_data, l.created_at
         from logs l
         join actions a on a.id = l.action_id
         left join users u on u.id = l.user_id
         left join areas ar on ar.id = l.area_id
        where l.target_table = $1
          and l.target_id = $2
        order by l.created_at desc, l.id desc
        limit $3`,
      [targetTable, targetId, limit],
    );
    return rows;
  }

  /**
   * The trail for a set of areas, newest first (RF-USR-04). Rides `idx_logs_area_id`.
   *
   * @param {number[]} areaIds
   */
  async getLogsForAreas(areaIds, limit = 100) {
    const rows = await this.#rows(
      `select l.id, l.user_id, u.full_name as user_full_name, a.code as action_code,
              l.area_id, ar.name as area_name,
              l.target_table, l.target_id, l.before_data, l.after_data, l.created_at
         from logs l
         join actions a on a.id = l.action_id
         left join users u on u.id = l.user_id
         left join areas ar on ar.id = l.area_id
        where l.area_id = any(coalesce($1::bigint[], '{}'::bigint[]))
        order by l.created_at desc, l.id desc
        limit $2`,
      [this.#idArray(areaIds), limit],
    );
    return rows;
  }

  /**
   * Creates an area and, when given, its first leader and its parent, in one
   * data-modifying CTE -- the same shape as createUser(). Neither side write can be left
   * behind by a failure of the other.
   *
   * @param {object} input
   * @param {string} input.name
   * @param {string|null} input.description
   * @param {number|null} [input.userId] First leader; null writes no membership.
   * @param {number|null} [input.parentAreaId] Null leaves the area a root.
   * @returns {Promise<object>} The area row plus `parent_area_id` as written.
   */
  async createArea({ name, description, userId = null, parentAreaId = null }) {
    const [row] = await this.#rows(
      `with created as (
         insert into areas (name, description)
         values ($1, $2)
         returning id, name, description
       ),
       lead as (
         insert into area_members (user_id, area_id, is_area_leader)
         select $3::bigint, created.id, true
           from created
          where $3::bigint is not null
       ),
       parent as (
         insert into area_hierarchy (child_area_id, parent_area_id)
         select created.id, $4::bigint
           from created
          where $4::bigint is not null
       )
       select id, name, description, $4::bigint as parent_area_id from created`,
      [name, description, userId, parentAreaId],
    );
    return row;
  }

  /** The areas in use, or with `includeRetired` every one. */
  async getAreas({ includeRetired = false } = {}) {
    const rows = await this.#rows(
      "select id, name, description, is_active from areas where is_active or $1::boolean order by name",
      [includeRetired],
    );
    return rows;
  }

  async updateArea(areaId, { name, description }) {
    const [row] = await this.#rows(
      `update areas
        set name = $2,
            description = $3
        where id = $1
        returning id, name, description, is_active`,
      [areaId, name, description],
    );
    return row ?? null;
  }

  /** Retires an area, or with `isActive` brings it back. */
  async setAreaActive(areaId, isActive) {
    const [row] = await this.#rows(
      `update areas set is_active = $2 where id = $1
        returning id, name, description, is_active`,
      [areaId, isActive],
    );
    return row ?? null;
  }

  /** What still uses an area, as counts: an area with none of it may be retired (RF-USR-09). */
  async areaUsage(areaId) {
    const [row] = await this.#rows(
      `select
        (select count(*) from users u
          where u.deleted_at is null
            and (u.primary_area_id = $1 or exists (
              select 1 from area_members am where am.user_id = u.id and am.area_id = $1)))::int as people,
        (select count(*) from area_hierarchy h
           join areas c on c.id = h.child_area_id and c.is_active
          where h.parent_area_id = $1)::int as sub_areas,
        (select count(*) from project_stages ps
           join flow_stages fs on fs.id = ps.flow_stage_id
           join flow_phases fp on fp.id = fs.phase_id
           join projects p on p.id = fp.project_id
          where fs.area_id = $1 and p.deleted_at is null
            and ps.status in ('pending', 'active', 'waiting_external'))::int as stages,
        (select count(*) from requests r
          where r.deleted_at is null and r.project_id is null
            and (r.area_id = $1 or exists (
              select 1 from flow_phases fp
                join flow_stages fs on fs.phase_id = fp.id
               where fp.request_id = r.id and fs.area_id = $1)))::int as requests,
        (select count(*) from workflows w
          where w.is_active and exists (
            select 1 from flow_phases fp
              join flow_stages fs on fs.phase_id = fp.id
             where fs.area_id = $1
               and fp.workflow_version_id = (
                 select v.id from workflow_versions v
                  where v.workflow_id = w.id order by v.version desc limit 1)))::int as templates`,
      [areaId],
    );
    return row;
  }

  /**
   * Hard delete; `areas` has no `deleted_at`. The 23503 an area with history raises tells
   * orchestration to retire it instead.
   */
  async deleteArea(areaId) {
    const [row] = await this.#rows(
      `delete from areas
        where id = $1
        returning id, name, description, is_active`,
      [areaId],
    );
    return row ?? null;
  }

  async getAreaById(areaId) {
    const [row] = await this.#rows(
      "select id, name, description, is_active from areas where id = $1",
      [areaId],
    );
    return row ?? null;
  }

  async getAreaByName(name) {
    const [row] = await this.#rows(
      "select id, name, description from areas where lower(name) = lower($1)",
      [name],
    );
    return row ?? null;
  }

  /** Upserts a membership, so adding a leader and promoting a member are the same call. */
  async setAreaMembership(userId, areaId, isAreaLeader) {
    const [row] = await this.#rows(
      `insert into area_members (user_id, area_id, is_area_leader)
        values ($1, $2, $3)
        on conflict (user_id, area_id) do update
          set is_area_leader = excluded.is_area_leader
        returning user_id, area_id, is_area_leader`,
      [userId, areaId, isAreaLeader],
    );
    return row;
  }

  async removeAreaMembership(userId, areaId) {
    const [row] = await this.#rows(
      `delete from area_members
        where user_id = $1 and area_id = $2
        returning user_id, area_id, is_area_leader`,
      [userId, areaId],
    );
    return row ?? null;
  }

  /**
   * A user's areas with their names joined in. getAreaMemberships() is the id-only
   * version that authorisation checks use.
   */
  async getUserAreas(userId) {
    const rows = await this.#rows(
      `select a.id, a.name, a.description, am.is_area_leader
         from area_members am
         join areas a on a.id = am.area_id
        where am.user_id = $1
        order by a.name`,
      [userId],
    );
    return rows;
  }

  /**
   * The areas of a SET of users, for the same reason getAreaMembersForAreas() exists:
   * shaping a page of users is then two queries rather than one plus N.
   *
   * @param {number[]} userIds
   * @returns {Promise<object[]>} Rows carry `user_id` so the caller can group them.
   */
  async getAreasForUsers(userIds) {
    const rows = await this.#rows(
      `select am.user_id, a.id, a.name, am.is_area_leader
         from area_members am
         join areas a on a.id = am.area_id
        where am.user_id = any(coalesce($1::bigint[], '{}'::bigint[]))
        order by a.name`,
      [this.#idArray(userIds)],
    );
    return rows;
  }

  async isUserAreaLeader(userId, areaId) {
    const [row] = await this.#rows(
      `select is_area_leader
         from area_members
        where user_id = $1
          and area_id = $2`,
      [userId, areaId],
    );
    return row?.is_area_leader ?? false;
  }

  async isUserMemberOfArea(userId, areaId) {
    const [row] = await this.#rows(
      `select 1 as is_member
         from area_members
        where user_id = $1
          and area_id = $2`,
      [userId, areaId],
    );
    return row?.is_member === 1;
  }

  /** Whether `userId` leads `areaId` or any area above it (RF-USR-04). */
  async leadsArea(userId, areaId) {
    const [row] = await this.#rows(
      `with recursive up as (
           select $2::bigint as id
         union all
           select h.parent_area_id
             from area_hierarchy h
             join up on up.id = h.child_area_id
       ) cycle id set is_cycle using path
       select exists (
         select 1
           from up
           join area_members am on am.area_id = up.id
          where not up.is_cycle and am.user_id = $1::bigint and am.is_area_leader
       ) as leads`,
      [userId, areaId],
    );
    return row.leads;
  }

  /** The ids of the areas `userId` leads and of those below them (RF-USR-04). */
  async areasUnder(userId) {
    const rows = await this.#rows(
      `with recursive down as (
           select area_id as id from area_members where user_id = $1 and is_area_leader
         union all
           select h.child_area_id
             from area_hierarchy h
             join down on down.id = h.parent_area_id
       ) cycle id set is_cycle using path
       select distinct id from down where not is_cycle`,
      [userId],
    );
    return rows.map((row) => row.id);
  }

  /**
   * Whether `userId` takes part in a project (RF-USR-06): created it, holds one of its stages, is in
   * an area with a stage in it, or leads an area above one of those (RF-USR-04).
   */
  async takesPartInProject(userId, projectId) {
    const [row] = await this.#rows(
      `with recursive stage_areas as (
           select distinct fs.area_id as id
             from flow_phases fp
             join flow_stages fs on fs.phase_id = fp.id
            where fp.project_id = $2::bigint
       ), up as (
           select id from stage_areas
         union all
           select h.parent_area_id
             from area_hierarchy h
             join up on up.id = h.child_area_id
       ) cycle id set is_cycle using path
       select exists (select 1 from projects where id = $2::bigint and created_by = $1::bigint)
           or exists (select 1
                        from flow_phases fp
                        join flow_stages fs on fs.phase_id = fp.id
                        join project_stages ps on ps.flow_stage_id = fs.id
                       where fp.project_id = $2::bigint and ps.assigned_to = $1::bigint)
           or exists (select 1
                        from area_members am
                       where am.user_id = $1::bigint and am.area_id in (select id from stage_areas))
           or exists (select 1
                        from up
                        join area_members am on am.area_id = up.id
                       where not up.is_cycle and am.user_id = $1::bigint and am.is_area_leader) as part`,
      [userId, projectId],
    );
    return row.part;
  }

  /** One area's members, leaders first then alphabetical. */
  async getAreaMembers(areaId) {
    const rows = await this.#rows(
      `select u.id, u.email, u.full_name, r.name as role_name, am.is_area_leader
         from area_members am
         join users u on u.id = am.user_id
         join roles r on r.id = u.role_id
        where am.area_id = $1
          and u.deleted_at is null
        order by am.is_area_leader desc, u.full_name`,
      [areaId],
    );
    return rows;
  }

  /** Members of a set of areas in one query, so drawing the org chart is not 1+N. */
  async getAreaMembersForAreas(areaIds) {
    const rows = await this.#rows(
      `select am.area_id, u.id, u.email, u.full_name, r.name as role_name,
              am.is_area_leader
         from area_members am
         join users u on u.id = am.user_id
         join roles r on r.id = u.role_id
        where am.area_id = any(coalesce($1::bigint[], '{}'::bigint[]))
          and u.deleted_at is null
        order by am.is_area_leader desc, u.full_name`,
      [this.#idArray(areaIds)],
    );
    return rows;
  }

  /** Upserts the child's parent. `child_area_id` is the whole key: one parent per area. */
  async setAreaParent(childAreaId, parentAreaId) {
    const [row] = await this.#rows(
      `insert into area_hierarchy (child_area_id, parent_area_id)
        values ($1, $2)
        on conflict (child_area_id) do update
          set parent_area_id = excluded.parent_area_id
        returning child_area_id, parent_area_id`,
      [childAreaId, parentAreaId],
    );
    return row;
  }

  async clearAreaParent(childAreaId) {
    const [row] = await this.#rows(
      `delete from area_hierarchy
        where child_area_id = $1
        returning child_area_id, parent_area_id`,
      [childAreaId],
    );
    return row ?? null;
  }

  async getAreaParent(childAreaId) {
    const [row] = await this.#rows(
      `select a.id, a.name, a.description
         from area_hierarchy h
         join areas a on a.id = h.parent_area_id
        where h.child_area_id = $1`,
      [childAreaId],
    );
    return row ?? null;
  }

  /**
   * Cycle guard for setAreaParent(): is `candidateId` below `ancestorId`? Carries a
   * CYCLE clause so an already-corrupt table cannot hang the check for corruption.
   */
  async isAreaDescendantOf(candidateId, ancestorId) {
    const [row] = await this.#rows(
      `with recursive descendants as (
           select child_area_id as id
             from area_hierarchy
            where parent_area_id = $2
         union all
           select h.child_area_id
             from area_hierarchy h
             join descendants d on d.id = h.parent_area_id
       ) cycle id set is_cycle using path
       select 1 as found
         from descendants
        where id = $1 and not is_cycle
        limit 1`,
      [candidateId, ancestorId],
    );
    return row?.found === 1;
  }

  /**
   * One row per area with its parent and computed depth. A null `rootAreaId` walks the
   * whole forest, an id walks that subtree only (RF-USR-04). The CYCLE clause drops
   * repeated rows instead of recursing forever.
   */
  async getAreaTreeRows(rootAreaId = null) {
    const rows = await this.#rows(
      `with recursive tree as (
           select a.id, a.name, a.description, h.parent_area_id, 0 as depth
             from areas a
             left join area_hierarchy h on h.child_area_id = a.id
            where case
                    when $1::bigint is null then h.child_area_id is null
                    else a.id = $1::bigint
                  end
              and a.is_active
         union all
           select a.id, a.name, a.description, h.parent_area_id, t.depth + 1
             from tree t
             join area_hierarchy h on h.parent_area_id = t.id
             join areas a on a.id = h.child_area_id and a.is_active
       ) cycle id set is_cycle using path
       select id, name, description, parent_area_id, depth
         from tree
        where not is_cycle
        order by depth, name`,
      [rootAreaId],
    );
    return rows;
  }

  async createRole({ name, description }) {
    const [row] = await this.#rows(
      `insert into roles (name, description)
        values ($1, $2)
        returning id, name, description`,
      [name, description],
    );
    return row;
  }

  async getRoles() {
    const rows = await this.#rows(
      "select id, name, description from roles order by name",
    );
    return rows;
  }

  async getRoleById(roleId) {
    const [row] = await this.#rows(
      "select id, name, description from roles where id = $1",
      [roleId],
    );
    return row ?? null;
  }

  async getRoleByName(name) {
    const [row] = await this.#rows(
      "select id, name, description from roles where lower(name) = lower($1)",
      [name],
    );
    return row ?? null;
  }

  async updateRole(roleId, { name, description }) {
    const [row] = await this.#rows(
      `update roles
        set name = $2,
            description = $3
        where id = $1
        returning id, name, description`,
      [roleId, name, description],
    );
    return row ?? null;
  }

  /**
   * Deletes a role. Its users are not reassigned — `users.role_id` is NOT NULL with no
   * defensible default — so orchestration counts the holders and refuses first.
   */
  async deleteRole(roleId) {
    const [row] = await this.#rows(
      `delete from roles
        where id = $1
        returning id, name, description`,
      [roleId],
    );
    return row ?? null;
  }

  /** Counts live users holding a role. */
  async countUsersWithRole(roleId) {
    const [row] = await this.#rows(
      `select count(*)::int as count
         from users
        where role_id = $1
          and deleted_at is null`,
      [roleId],
    );
    return row?.count ?? 0;
  }

  async createPermission({ code, label, description }) {
    const [row] = await this.#rows(
      `insert into permissions (code, label, description)
        values ($1, $2, $3)
        returning id, code, label, description`,
      [code, label, description],
    );
    return row;
  }

  async getPermissions() {
    const rows = await this.#rows(
      "select id, code, label, description from permissions order by code",
    );
    return rows;
  }

  async getPermissionById(permissionId) {
    const [row] = await this.#rows(
      "select id, code, label, description from permissions where id = $1",
      [permissionId],
    );
    return row ?? null;
  }

  async getPermissionByCode(code) {
    const [row] = await this.#rows(
      "select id, code, label, description from permissions where code = $1",
      [code],
    );
    return row ?? null;
  }

  async updatePermission(permissionId, { code, label, description }) {
    const [row] = await this.#rows(
      `update permissions
        set code = $2,
            label = $3,
            description = $4
        where id = $1
        returning id, code, label, description`,
      [permissionId, code, label, description],
    );
    return row ?? null;
  }

  /** Deletes a permission; `role_permissions` cascades, revoking it everywhere. */
  async deletePermission(permissionId) {
    const [row] = await this.#rows(
      `delete from permissions
        where id = $1
        returning id, code, label, description`,
      [permissionId],
    );
    return row ?? null;
  }

  /** One role's grants as full rows; getRolePermissionCodes() is the codes-only version. */
  async getRolePermissions(roleId) {
    const rows = await this.#rows(
      `select p.id, p.code, p.label, p.description
         from role_permissions rp
         join permissions p on p.id = rp.permission_id
        where rp.role_id = $1
        order by p.code`,
      [roleId],
    );
    return rows;
  }

  /**
   * Grants a permission to a role.
   *
   * @returns {Promise<object | null>} null when the grant already existed.
   */
  async grantPermissionToRole(roleId, permissionId) {
    const [row] = await this.#rows(
      `insert into role_permissions (role_id, permission_id)
        values ($1, $2)
        on conflict (role_id, permission_id) do nothing
        returning role_id, permission_id`,
      [roleId, permissionId],
    );
    return row ?? null;
  }

  async revokePermissionFromRole(roleId, permissionId) {
    const [row] = await this.#rows(
      `delete from role_permissions
        where role_id = $1 and permission_id = $2
        returning role_id, permission_id`,
      [roleId, permissionId],
    );
    return row ?? null;
  }

  /**
   * Replaces a role's whole grant set in one CTE, so the role is never momentarily
   * stripped. A grant that survives the edit is not removed and re-added.
   *
   * @returns {Promise<object[]>} The resolved permissions; fewer rows than ids means one
   *   id names no permission, which orchestration refuses.
   */
  async setRolePermissions(roleId, permissionIds) {
    const rows = await this.#rows(
      `with revoked as (
         delete from role_permissions
          where role_id = $1
            and permission_id <> all(coalesce($2::bigint[], '{}'::bigint[]))
       ),
       granted as (
         insert into role_permissions (role_id, permission_id)
         select $1, p.id
           from permissions p
          where p.id = any(coalesce($2::bigint[], '{}'::bigint[]))
         on conflict (role_id, permission_id) do nothing
       )
       select p.id, p.code, p.label, p.description
         from permissions p
        where p.id = any(coalesce($2::bigint[], '{}'::bigint[]))
        order by p.code`,
      [roleId, this.#idArray(permissionIds)],
    );
    return rows;
  }

  /**
   * A request. `folio` comes from the sequence, never from the caller (RF-SOL-03). A 23505 on
   * `uq_requests_sheet_hash` means that row of that book is already in.
   */
  async createRequest({
    schemaVersionId, title, data = {}, requester = null, areaId = null, statusId,
    assigneeId = null, priority = 0, source = 'manual', sheetId = null,
    sourceIndex = null, sourceData = null, sourceHash = null, possibleDuplicateOf = null,
    folderId = null, createdBy = null, formLinkId = null,
  }) {
    const [row] = await this.#rows(
      `insert into requests (
        schema_version_id, title, data, requester, area_id, status_id, assignee_id,
        priority, source, sheet_id, source_index, source_data, source_hash,
        possible_duplicate_of, folder_id, created_by, form_link_id
      )
      values (
        $1, $2, $3::jsonb, $4, $5::bigint, $6, $7::bigint,
        $8, $9, $10::bigint, $11::int, $12::jsonb, $13,
        $14::bigint, $15::bigint, $16::bigint, $17::bigint
      )
      returning *`,
      [
        schemaVersionId, title, JSON.stringify(data ?? {}), requester, areaId, statusId,
        assigneeId, priority, source, sheetId, sourceIndex,
        sourceData === null ? null : JSON.stringify(sourceData), sourceHash,
        possibleDuplicateOf, folderId, createdBy, formLinkId,
      ],
    );
    return row;
  }

  /** One request with the format it was captured under and the project it became. */
  async getRequest(requestId) {
    const [row] = await this.#rows(
      `select
        r.*,
        v.version as schema_version, v.fields as schema_fields,
        sc.id as schema_id, sc.code as schema_code, sc.name as schema_name,
        st.code as status_code, st.label as status_label, st.is_terminal as status_is_terminal,
        a.name as area_name,
        u.full_name as assignee_name,
        c.full_name as created_by_name,
        p.key as project_key, p.title as project_title,
        sh.name as sheet_name,
        d.folio as duplicate_of_folio,
        wv.version as flow_version, w.id as flow_workflow_id, w.name as flow_workflow_name,
        ${this.#phasesJson('r.id', 'request_id')} as flow_phases
      from requests r
      join schema_versions v on v.id = r.schema_version_id
      join schemas sc on sc.id = v.schema_id
      join statuses st on st.id = r.status_id
      left join areas a on a.id = r.area_id
      left join users u on u.id = r.assignee_id
      left join users c on c.id = r.created_by
      left join projects p on p.id = r.project_id
      left join sheets sh on sh.id = r.sheet_id
      left join requests d on d.id = r.possible_duplicate_of
      left join workflow_versions wv on wv.id = r.workflow_version_id
      left join workflows w on w.id = wv.workflow_id
      where r.id = $1 and r.deleted_at is null`,
      [requestId],
    );
    return row ?? null;
  }

  /**
   * The inbox (RF-SOL-04, RF-SOL-05). `converted` null means "not yet converted", which is what
   * a working inbox shows; true or false ask for one side explicitly.
   */
  async listRequests({
    areaId = null, statusId = null, assigneeId = null, requester = null, sheetId = null,
    schemaId = null, q = null, converted = null, duplicates = null, source = null,
    routed = null, sort = 'priority', limit = 50, offset = 0,
  } = {}) {
    return this.#rows(
      `select
        r.id, r.folio, r.title, r.requester, r.area_id, r.status_id, r.status_since,
        r.assignee_id, r.priority, r.source, r.sheet_id, r.project_id,
        r.possible_duplicate_of, r.created_at,
        -- Cuántas hay en total con estos filtros, antes del limit: una bandeja tiene que poder
        -- decir cuánto falta por ver, y repetir el WHERE en un count aparte es la forma de que
        -- las dos consultas dejen de coincidir.
        count(*) over () as total,
        st.code as status_code, st.label as status_label,
        a.name as area_name,
        u.full_name as assignee_name,
        sc.code as schema_code, sc.name as schema_name,
        p.key as project_key,
        exists (select 1 from flow_phases fp where fp.request_id = r.id) as has_flow,
        -- Cuántos campos obligatorios de su formato siguen sin valor. Una fila importada de un
        -- concentrador puede entrar incompleta a propósito (§2.16): lo que se niega es volverla
        -- proyecto, no que exista, así que la bandeja tiene que poder decir cuántas lo están.
        (select count(*)::int
           from jsonb_array_elements(
                  coalesce(v.fields->'deliverables', '[]'::jsonb)
                  || coalesce(v.fields->'information', '[]'::jsonb)) f
          where coalesce((f->>'required')::boolean, false)
            and nullif(r.data->>(f->>'code'), '') is null) as missing_required,
        (select coalesce(json_agg(distinct fa.name), '[]'::json)
          from flow_phases fp
          join flow_stages fs on fs.phase_id = fp.id
          join areas fa on fa.id = fs.area_id
          where fp.request_id = r.id
            and fp.seq = (select min(seq) from flow_phases where request_id = r.id))
          as first_phase_areas
      from requests r
      join schema_versions v on v.id = r.schema_version_id
      join schemas sc on sc.id = v.schema_id
      join statuses st on st.id = r.status_id
      left join areas a on a.id = r.area_id
      left join users u on u.id = r.assignee_id
      left join projects p on p.id = r.project_id
      where r.deleted_at is null
        -- An area's inbox holds what was routed to it by hand and what has it in the first
        -- phase of its flow (DATAMODEL §2.5). -1 is "not routed at all": no area and no flow,
        -- which is how an imported row arrives and what somebody has to triage.
        and ($1::bigint is null
             or ($1::bigint = -1 and r.area_id is null
                 and not exists (select 1 from flow_phases fp where fp.request_id = r.id))
             or r.area_id = $1::bigint
             or exists (
               select 1 from flow_phases fp
               join flow_stages fs on fs.phase_id = fp.id
               where fp.request_id = r.id and fs.area_id = $1::bigint
                 and fp.seq = (select min(seq) from flow_phases where request_id = r.id)))
        and ($2::bigint is null or r.status_id = $2::bigint)
        and ($3::bigint is null or r.assignee_id = $3::bigint)
        and ($4::text is null or lower(r.requester) = lower($4))
        and ($5::bigint is null or r.sheet_id = $5::bigint)
        and ($6::bigint is null or sc.id = $6::bigint)
        and ($7::text is null or r.title ilike '%' || $7 || '%' or r.folio ilike $7 || '%')
        and ($8::boolean is null
             or ($8::boolean and r.project_id is not null)
             or (not $8::boolean and r.project_id is null))
        and ($9::boolean is null
             or ($9::boolean and r.possible_duplicate_of is not null)
             or (not $9::boolean and r.possible_duplicate_of is null))
        and ($10::text is null or r.source = $10::text)
        -- Routed is the step the inbox tabs split on: a request nobody has yet (no area and
        -- no flow) against one an area already holds. The negative case is the same condition
        -- as areaId -1, so one of the two filters is enough.
        and ($11::boolean is null
             or ($11::boolean = (r.area_id is not null
                 or exists (select 1 from flow_phases fp where fp.request_id = r.id))))
      order by
        case when $12::text = 'priority' then r.priority end desc nulls last,
        r.created_at desc, r.id desc
      limit $13 offset $14`,
      [
        areaId, statusId, assigneeId, requester, sheetId, schemaId, q,
        converted, duplicates, source, routed, sort, limit, offset,
      ],
    );
  }

  /** Only the keys the caller sent; `data` is replaced whole when given. */
  async updateRequest(requestId, {
    title = null, requester = null, areaId = null, assigneeId = null, priority = null,
    data = null, possibleDuplicateOf = null, clearDuplicate = false,
  }) {
    const [row] = await this.#rows(
      `update requests set
        title       = coalesce($2, title),
        requester   = coalesce($3, requester),
        area_id     = coalesce($4::bigint, area_id),
        assignee_id = coalesce($5::bigint, assignee_id),
        priority    = coalesce($6::int, priority),
        data        = coalesce($7::jsonb, data),
        possible_duplicate_of = case
                                  when $9 then null
                                  else coalesce($8::bigint, possible_duplicate_of)
                                end
      where id = $1 and deleted_at is null
      returning *`,
      [
        requestId, title, requester, areaId, assigneeId, priority,
        data === null ? null : JSON.stringify(data), possibleDuplicateOf, clearDuplicate,
      ],
    );
    return row ?? null;
  }

  /** `status_since` moves in the same UPDATE, per DATAMODEL 2.7. */
  async setRequestStatus(requestId, statusId) {
    const [row] = await this.#rows(
      `update requests
        set status_id = $2, status_since = current_timestamp
      where id = $1 and deleted_at is null
      returning *`,
      [requestId, statusId],
    );
    return row ?? null;
  }

  async deleteRequest(requestId) {
    const [row] = await this.#rows(
      `update requests
        set deleted_at = current_timestamp
      where id = $1 and deleted_at is null
      returning *`,
      [requestId],
    );
    return row ?? null;
  }

  /**
   * The request a freshly imported row is probably a correction of: same book, same normalised
   * title and requester, not yet converted. What `possible_duplicate_of` points at.
   */
  async findProbableDuplicate({ sheetId, title, requester = null }) {
    const [row] = await this.#rows(
      `select id, folio, title
      from requests
      where sheet_id = $1
        and deleted_at is null
        and lower(btrim(title)) = lower(btrim($2))
        and coalesce(lower(btrim(requester)), '') = coalesce(lower(btrim($3)), '')
      order by id desc
      limit 1`,
      [sheetId, title, requester],
    );
    return row ?? null;
  }

  /** Every hash already taken from a book, so an import can skip what it has seen. */
  async listSourceHashes(sheetId) {
    const rows = await this.#rows(
      `select source_hash from requests
        where sheet_id = $1 and source_hash is not null and deleted_at is null
      union
      select source_hash from sheet_row_marks where sheet_id = $1`,
      [sheetId],
    );
    return new Set(rows.map((row) => row.source_hash));
  }

  /**
   * Marks rows as already seen without creating anything. Returns how many marks are new: a hash
   * already marked, or already carried by a request, is left alone.
   */
  async markSheetRows({ sheetId, hashes, markedBy = null }) {
    if (hashes.length === 0) return 0;

    const rows = await this.#rows(
      `insert into sheet_row_marks (sheet_id, source_hash, marked_by)
      select $1, h, $3 from unnest($2::text[]) as h
      on conflict (sheet_id, source_hash) do nothing
      returning id`,
      [sheetId, hashes, markedBy],
    );
    return rows.length;
  }

  /** Undoes the marking for a book. Returns how many marks went. */
  async clearSheetMarks(sheetId) {
    const rows = await this.#rows(
      'delete from sheet_row_marks where sheet_id = $1 returning id',
      [sheetId],
    );
    return rows.length;
  }

  /** How many rows of a book are marked as seen without a request behind them. */
  async countSheetMarks(sheetId) {
    const [row] = await this.#rows(
      'select count(*)::int as n from sheet_row_marks where sheet_id = $1',
      [sheetId],
    );
    return row?.n ?? 0;
  }

  /**
   * A project, the requests it converts, its first field values and its first stages, in one
   * statement. `key` omitted takes the sequence default.
   */
  async createProject({
    key = null, title, description = null, requester = null, schemaVersionId = null,
    statusId, priority = 0, hasCost = false, carriedOver = false,
    startsOn = null, dueOn = null, folderId = null, eventCollectionId = null, createdBy = null,
    requestIds = [], fieldValues = [], stages = [],
    flowRequestId = null, discardFlowRequestIds = [], workflowVersionId = null,
  }) {
    const [row] = await this.#rows(
      `with created as (
        insert into projects (
          key, title, description, requester, schema_version_id, status_id,
          priority, has_cost, carried_over, starts_on, due_on,
          folder_id, event_collection_id, created_by, workflow_version_id
        )
        values (
          coalesce($1, 'PRY-' || to_char(nextval('projects_key_seq'), 'FM000000')),
          $2, $3, $4, $5::bigint, $6,
          $7, $8, $9, $10::date, $11::date,
          $12::bigint, $13::bigint, $14::bigint, $31::bigint
        )
        returning *
      ),
      linked as (
        update requests r
          set project_id = created.id
        from created
        where r.id = any($15::bigint[]) and r.project_id is null and r.deleted_at is null
        returning r.id
      ),
      values_inserted as (
        insert into project_field_values (project_id, key, value)
        select created.id, v.key, v.value
        from created, unnest($16::text[], $17::text[]) as v(key, value)
        returning 1
      ),
      stage_input as (
        select * from unnest(
          $18::bigint[], $19::text[], $20::int[], $21::int[], $22::text[], $23::text[],
          $24::text[], $25::text[], $26::text[], $27::text[], $28::text[]
        ) as st(
          area_id, title, seq, position, status, assigned_to,
          inputs, outputs, input_note, output_note, estimated_days
        )
      ),
      phases_inserted as (
        insert into flow_phases (project_id, seq, name)
        select distinct created.id, si.seq, 'Fase ' || si.seq
        from created, stage_input si
        returning id, seq
      ),
      definitions_inserted as (
        insert into flow_stages (
          phase_id, seq, area_id, title, input_keys, output_keys,
          input_note, output_note, estimated_days
        )
        select
          ph.id, si.position, si.area_id, si.title, si.inputs::jsonb, si.outputs::jsonb,
          nullif(si.input_note, ''), nullif(si.output_note, ''),
          nullif(si.estimated_days, '')::int
        from stage_input si
        join phases_inserted ph on ph.seq = si.seq
        returning id, phase_id, seq
      ),
      stages_inserted as (
        insert into project_stages (flow_stage_id, status, started_at, assigned_to)
        select
          d.id, si.status,
          case when si.status = 'active' then current_timestamp end,
          nullif(btrim(si.assigned_to), '')::bigint
        from stage_input si
        join phases_inserted ph on ph.seq = si.seq
        join definitions_inserted d on d.phase_id = ph.id and d.seq = si.position
        returning 1
      ),
      all_linked as (
        select (select count(*) from linked) = coalesce(cardinality($15::bigint[]), 0) as ok
      ),
      moved_phases as (
        update flow_phases fp
          set request_id = null, project_id = created.id
        from created, all_linked
        where fp.request_id = $29::bigint and all_linked.ok
        returning fp.id, fp.seq
      ),
      moved_first as (
        select min(seq) as seq from moved_phases
      ),
      moved_executions as (
        insert into project_stages (flow_stage_id, status, started_at, assigned_to)
        select
          fs.id,
          case when mp.seq = mf.seq then 'active' else 'pending' end,
          case when mp.seq = mf.seq then current_timestamp end,
          case when exists (
            select 1 from area_members m
            join users u on u.id = m.user_id
            where m.area_id = fs.area_id and m.user_id = fs.default_assignee_id
              and u.deleted_at is null
          ) then fs.default_assignee_id end
        from moved_phases mp
        cross join moved_first mf
        join flow_stages fs on fs.phase_id = mp.id
        returning 1
      ),
      moved_unsuggested as (
        update flow_stages set default_assignee_id = null
        where phase_id in (select id from moved_phases) and default_assignee_id is not null
        returning 1
      ),
      discarded_flows as (
        delete from flow_phases
        where request_id = any(coalesce($30::bigint[], '{}'::bigint[]))
          and (select ok from all_linked)
        returning request_id
      )
      select
        created.*,
        (select count(*) from linked)::int as linked_count,
        ((select count(*) from stages_inserted) + (select count(*) from moved_executions))::int
          as stage_count
      from created`,
      [
        key, title, description, requester, schemaVersionId, statusId,
        priority, hasCost, carriedOver, startsOn, dueOn,
        folderId, eventCollectionId, createdBy,
        this.#idArray(requestIds),
        this.#idArray(fieldValues.map((v) => v.key)),
        this.#idArray(fieldValues.map((v) => v.value)),
        this.#idArray(stages.map((st) => st.areaId)),
        this.#idArray(stages.map((st) => st.title)),
        this.#idArray(stages.map((st) => st.seq)),
        this.#idArray(stages.map((st) => st.position)),
        this.#idArray(stages.map((st) => st.status)),
        this.#idArray(stages.map((st) => (st.assignedTo == null ? '' : String(st.assignedTo)))),
        this.#idArray(stages.map((st) => JSON.stringify(st.inputs ?? []))),
        this.#idArray(stages.map((st) => JSON.stringify(st.outputs ?? []))),
        this.#idArray(stages.map((st) => st.inputNote ?? '')),
        this.#idArray(stages.map((st) => st.outputNote ?? '')),
        this.#idArray(stages.map((st) => (st.estimatedDays == null ? '' : String(st.estimatedDays)))),
        flowRequestId,
        this.#idArray(discardFlowRequestIds),
        workflowVersionId,
      ],
    );

    return row;
  }

  /** One project with its stages (and their approvals), field values and linked requests. */
  async getProject(projectId) {
    const [row] = await this.#rows(
      `select
        p.*, ${IN_CLOSURE} as in_closure,
        s.code as status_code, s.label as status_label, s.is_terminal as status_is_terminal,
        u.full_name as created_by_name,
        coalesce(stages.list, '[]'::json) as stages,
        coalesce(fv.list, '[]'::json) as field_values,
        coalesce(req.list, '[]'::json) as requests
      from projects p
      join statuses s on s.id = p.status_id
      left join users u on u.id = p.created_by
      left join lateral (
        select json_agg(stage order by phase_seq, stage_position, stage_attempt, stage_id) as list
        from (
          select
            ps.id as stage_id, fp.seq as phase_seq, fs.seq as stage_position,
            ps.attempt as stage_attempt,
            json_build_object(
              'id', ps.id, 'flowStageId', ps.flow_stage_id, 'phaseId', fp.id,
              'phaseName', fp.name, 'seq', fp.seq, 'position', fs.seq,
              'areaId', fs.area_id, 'areaName', a.name, 'title', fs.title,
              'attempt', ps.attempt, 'status', ps.status,
              'blockedReason', ps.blocked_reason, 'assignedTo', ps.assigned_to,
              'assignedToName', au.full_name, 'eventId', ps.event_id,
              'startedAt', ps.started_at, 'endedAt', ps.ended_at, 'createdAt', ps.created_at,
              'inputs', fs.input_keys, 'outputs', fs.output_keys,
              'inputNote', fs.input_note, 'outputNote', fs.output_note,
              'estimatedDays', fs.estimated_days,
              'deliveryNote', ps.delivery_note, 'deliveryFileId', df.id,
              'deliveryFileName', df.name, 'deliveredBy', ps.delivered_by,
              'deliveredByName', du.full_name, 'deliveredAt', ps.delivered_at,
              'approvals', coalesce(ap.list, '[]'::json)
            ) as stage
          from ${STAGE_FROM}
          left join users au on au.id = ps.assigned_to
          left join files df on df.id = ps.delivery_file_id and df.deleted_at is null
          left join users du on du.id = ps.delivered_by
          left join lateral (
            select json_agg(json_build_object(
              'id', v.id, 'decision', v.decision, 'approverUserId', v.approver_user_id,
              'approverName', vu.full_name, 'comment', v.comment,
              'evidenceFileId', v.evidence_file_id, 'decidedAt', v.decided_at
            ) order by v.decided_at, v.id) as list
            from approvals v
            left join users vu on vu.id = v.approver_user_id
            where v.project_stage_id = ps.id
          ) ap on true
          where fp.project_id = p.id
        ) ordered
      ) stages on true
      left join lateral (
        select json_agg(json_build_object(
          'key', f.key, 'value', f.value, 'producedByStageId', f.produced_by_stage_id,
          'updatedAt', f.updated_at
        ) order by f.key) as list
        from project_field_values f
        where f.project_id = p.id
      ) fv on true
      left join lateral (
        select json_agg(json_build_object(
          'id', r.id, 'folio', r.folio, 'title', r.title
        ) order by r.id) as list
        from requests r
        where r.project_id = p.id and r.deleted_at is null
      ) req on true
      where p.id = $1 and p.deleted_at is null`,
      [projectId],
    );

    return row ?? null;
  }

  /**
   * The board (RF-PRY-02, RF-SOL-05). `state` is open | closed | archived | all; `areaId`
   * matches a project with a stage in that area; `fieldKey`/`fieldValue` is RF-IMP-08's
   * equality lookup over produced values.
   */
  async listProjects({
    q = null, statusId = null, areaId = null, requester = null,
    hasCost = null, carriedOver = null, state = 'open',
    fieldKey = null, fieldValue = null, assignedTo = null, viewerId = null, mine = false,
    sort = 'priority', limit = 50, offset = 0,
  } = {}) {
    return this.#rows(
      `select
        p.id, p.key, p.title, p.requester, p.status_id, p.status_since, p.priority,
        p.has_cost, p.carried_over, p.starts_on, p.due_on, ${IN_CLOSURE} as in_closure,
        p.closed_at, p.archived_at, p.created_at, p.created_by,
        count(*) over () as total,
        s.code as status_code, s.label as status_label,
        (select count(*) from ${STAGE_FROM}
          where fp.project_id = p.id and ps.status in ('active', 'waiting_external'))::int
          as open_stage_count,
        -- The board says where a project is by naming its open stages, not by counting them:
        -- "Diseño gráfico - Propuesta" is what somebody can act on, a 2 is not.
        (select coalesce(json_agg(json_build_object(
            'id', ps.id, 'areaName', a.name, 'title', fs.title, 'status', ps.status
          ) order by fp.seq, fs.seq), '[]'::json)
          from ${STAGE_FROM}
          where fp.project_id = p.id and ps.status in ('active', 'waiting_external'))
          as open_stages,
        (select count(*) from requests r
          where r.project_id = p.id and r.deleted_at is null)::int as request_count,
        -- What the viewer has a part in, said per row so the board can mark it: a project they
        -- created, or one where a stage is theirs. Being in the area is not a part in it.
        ($11::bigint is not null and p.created_by = $11::bigint) as mine_created,
        ($11::bigint is not null and exists (
          select 1 from ${STAGE_FROM}
          where fp.project_id = p.id and ps.assigned_to = $11::bigint)) as mine_responsible
      from projects p
      join statuses s on s.id = p.status_id
      where p.deleted_at is null
        and case $7::text
              when 'open'     then p.closed_at is null and p.archived_at is null
              when 'closed'   then p.closed_at is not null
              when 'archived' then p.archived_at is not null
              else true
            end
        and ($1::text is null or p.title ilike '%' || $1 || '%' or p.key ilike $1 || '%')
        and ($2::bigint is null or p.status_id = $2::bigint)
        and ($3::bigint is null or exists (
              select 1 from flow_phases fp
              join flow_stages fs on fs.phase_id = fp.id
              where fp.project_id = p.id and fs.area_id = $3::bigint))
        and ($4::text is null or lower(p.requester) = lower($4))
        and ($5::boolean is null or p.has_cost = $5::boolean)
        and ($6::boolean is null or p.carried_over = $6::boolean)
        and ($8::text is null or exists (
              select 1 from project_field_values f
              where f.project_id = p.id and f.key = $8::text
                and ($9::text is null or f.value = $9::text)))
        and ($10::bigint is null or exists (
              select 1 from ${STAGE_FROM}
              where fp.project_id = p.id and ps.assigned_to = $10::bigint))
        and (not $12::boolean
             or p.created_by = $11::bigint
             or exists (
               select 1 from ${STAGE_FROM}
               where fp.project_id = p.id and ps.assigned_to = $11::bigint))
      order by
        case when $13::text = 'priority' then p.priority end desc nulls last,
        case when $13::text = 'due' then p.due_on end asc nulls last,
        p.created_at desc, p.id desc
      limit $14 offset $15`,
      [
        q, statusId, areaId, requester, hasCost, carriedOver, state,
        fieldKey, fieldValue, assignedTo, viewerId, mine, sort, limit, offset,
      ],
    );
  }

  /** Only the keys the caller sent. Those a project may be without are cleared by null and left by undefined. */
  async updateProject(projectId, {
    title = null, description, requester, priority = null,
    hasCost = null, carriedOver = null, startsOn, dueOn, key = null, noFinance = null,
  }) {
    const [row] = await this.#rows(
      `update projects set
        key          = coalesce($2, key),
        title        = coalesce($3, title),
        description  = case when $12::boolean then $4::text else description end,
        requester    = case when $13::boolean then $5::text else requester end,
        priority     = coalesce($6, priority),
        has_cost     = coalesce($7, has_cost),
        carried_over = coalesce($8, carried_over),
        starts_on    = case when $14::boolean then $9::date else starts_on end,
        due_on       = case when $15::boolean then $10::date else due_on end,
        no_finance   = coalesce($11::boolean, no_finance)
      where id = $1 and deleted_at is null
      returning *`,
      [
        projectId, key, title, description ?? null, requester ?? null, priority, hasCost, carriedOver,
        startsOn ?? null, dueOn ?? null, noFinance,
        description !== undefined, requester !== undefined, startsOn !== undefined, dueOn !== undefined,
      ],
    );
    return row ?? null;
  }

  /** `status_since` moves in the same UPDATE, per DATAMODEL 2.7. */
  async setProjectStatus(projectId, statusId) {
    const [row] = await this.#rows(
      `update projects
        set status_id = $2, status_since = current_timestamp
      where id = $1 and deleted_at is null
      returning *`,
      [projectId, statusId],
    );
    return row ?? null;
  }

  /** `closed_at` and `archived_at` are different acts; `stamp` names the column. */
  async stampProject(projectId, stamp) {
    const column = stamp === 'closed' ? 'closed_at' : 'archived_at';
    const [row] = await this.#rows(
      `update projects
        set ${column} = current_timestamp
      where id = $1 and deleted_at is null and ${column} is null
      returning *`,
      [projectId],
    );
    return row ?? null;
  }

  /**
   * Soft-deletes a project with what hangs from it, in one statement. Its requests go back to the
   * inbox without a project. Its open stages and print orders are cancelled, and its folders, files
   * and finance records are marked deleted, the last with their own log row (RF-USR-07).
   *
   * @returns {Promise<object|null>} The row plus `released`, the ids of the requests it let go.
   */
  async deleteProject(projectId, actorId = null) {
    const records = Object.entries({
      quotes: "quote_deleted", invoices: "invoice_deleted", oficios: "oficio_deleted",
      payments: "payment_deleted", receipts: "receipt_deleted",
    });
    const finance = records.map(([table, action]) => `
       gone_${table} as (
         update ${table} set deleted_at = current_timestamp
          where project_id in (select id from gone) and deleted_at is null
         returning *
       ),
       ${loggedChange(action, table, "$2", beforeRow(table), { source: `gone_${table}`, name: `logged_${table}` })}`);

    const [row] = await this.#rows(
      `with recursive gone as (
         update projects set deleted_at = current_timestamp
          where id = $1 and deleted_at is null
         returning *
       ),
       released as (
         update requests set project_id = null
          where project_id in (select id from gone)
         returning id
       ),
       cancelled_stages as (
         update project_stages ps
            set status = 'cancelled', blocked_reason = null,
                ended_at = coalesce(ps.ended_at, current_timestamp)
           from flow_stages fs, flow_phases fp
          where fs.id = ps.flow_stage_id and fp.id = fs.phase_id
            and fp.project_id in (select id from gone)
            and ps.status in ('pending', 'active', 'waiting_external')
         returning ps.id
       ),
       cancelled_prints as (
         update print_orders set status = 'cancelled'
          where project_id in (select id from gone) and status in ('pending', 'in_progress')
         returning id
       ),
       subtree as (
         select f.id from folders f
          where f.id in (select folder_id from gone) and f.deleted_at is null
         union all
         select f.id from folders f join subtree s on f.parent_id = s.id where f.deleted_at is null
       ),
       gone_files as (
         update files set deleted_at = current_timestamp
          where folder_id in (select id from subtree) and deleted_at is null
         returning id
       ),
       gone_folders as (
         update folders set deleted_at = current_timestamp
          where id in (select id from subtree)
         returning id
       ),${finance.join(",")}
       select gone.*, coalesce((select array_agg(id) from released), '{}') as released from gone`,
      [projectId, actorId],
    );
    return row ?? null;
  }

  /** Whether some project keeps its events in this calendar collection. */
  async isProjectCollection(collectionId) {
    const [row] = await this.#rows(
      `select exists (select 1 from projects where event_collection_id = $1) as taken`,
      [collectionId],
    );
    return row.taken;
  }

  /** Links unconverted requests to an existing project (RF-PRY-01). */
  async attachRequests(projectId, requestIds) {
    return this.#rows(
      `update requests
        set project_id = $1
      where id = any($2::bigint[]) and project_id is null and deleted_at is null
      returning id, folio, title`,
      [projectId, this.#idArray(requestIds)],
    );
  }

  /**
   * Adds a stage to a project: its phase (created as `Fase <seq>` when the project has none at
   * that seq), its definition at the end of that phase, and its first attempt, in one
   * statement. Returns the three rows so orchestration can audit each; `phase` is null when
   * the phase already existed.
   *
   * @returns {Promise<{ stage: object, definition: object, phase: object|null }>}
   */
  async addProjectStage({
    projectId, seq = 1, areaId, title, status = 'pending', assignedTo = null,
    inputs = [], outputs = [], inputNote = null, outputNote = null, estimatedDays = null,
  }) {
    const [row] = await this.#rows(
      `with phase_existing as (
        select id from flow_phases where project_id = $1 and seq = $2::int
      ),
      phase_new as (
        insert into flow_phases (project_id, seq, name)
        select $1, $2::int, 'Fase ' || $2::int
        where not exists (select 1 from phase_existing)
        returning *
      ),
      phase as (
        select id from phase_existing
        union all
        select id from phase_new
      ),
      definition as (
        insert into flow_stages (
          phase_id, seq, area_id, title, input_keys, output_keys,
          input_note, output_note, estimated_days
        )
        select
          phase.id,
          coalesce((select max(fs.seq) from flow_stages fs where fs.phase_id = phase.id), 0) + 1,
          $3, $4, $5::jsonb, $6::jsonb, $7::text, $8::text, $9::int
        from phase
        returning *
      ),
      execution as (
        insert into project_stages (flow_stage_id, attempt, status, assigned_to, started_at)
        select definition.id, 1, $10::text, $11::bigint,
          case when $10::text = 'active' then current_timestamp end
        from definition
        returning *
      )
      select
        to_json(execution.*) as stage,
        to_json(definition.*) as definition,
        (select to_json(phase_new.*) from phase_new) as phase
      from execution, definition`,
      [
        projectId, seq, areaId, title, JSON.stringify(inputs), JSON.stringify(outputs),
        inputNote, outputNote, estimatedDays, status, assignedTo,
      ],
    );
    return row;
  }

  async getProjectStage(stageId) {
    const [row] = await this.#rows(
      `select ${STAGE_COLUMNS}, p.deleted_at as project_deleted_at
      from ${STAGE_FROM}
      join projects p on p.id = fp.project_id
      where ps.id = $1`,
      [stageId],
    );
    return row ?? null;
  }

  async listProjectStages(projectId) {
    return this.#rows(
      `select ${STAGE_COLUMNS}, u.full_name as assigned_to_name
      from ${STAGE_FROM}
      left join users u on u.id = ps.assigned_to
      where fp.project_id = $1
      order by fp.seq, fs.seq, ps.attempt, ps.id`,
      [projectId],
    );
  }

  /**
   * Updates a stage's definition and its execution in one statement. The definition is
   * shared by every attempt, so a retitle or a new output reaches the history too; the
   * execution columns belong to this attempt alone.
   *
   * @returns {Promise<{ stage: object, definition: object|null }|null>}
   */
  async updateProjectStage(stageId, {
    title = null, status = null, blockedReason = null, assignedTo, clearBlocked = false,
    inputs = null, outputs = null,
    inputNote, outputNote, estimatedDays,
  }) {
    const definitionChanged =
      title !== null || inputs !== null || outputs !== null ||
      inputNote !== undefined || outputNote !== undefined || estimatedDays !== undefined;

    const [row] = await this.#rows(
      `with definition as (
        update flow_stages set
          title          = coalesce($2, title),
          input_keys     = coalesce($7::jsonb, input_keys),
          output_keys    = coalesce($8::jsonb, output_keys),
          input_note     = case when $9::boolean then $10::text else input_note end,
          output_note    = case when $11::boolean then $12::text else output_note end,
          estimated_days = case when $13::boolean then $14::int else estimated_days end
        where $15::boolean
          and id = (select flow_stage_id from project_stages where id = $1)
        returning *
      ),
      execution as (
        update project_stages set
          status         = coalesce($3, status),
          blocked_reason = case when $6 then null else coalesce($4, blocked_reason) end,
          assigned_to    = case when $16::boolean then $5::bigint else assigned_to end,
          started_at     = case
                             when started_at is null and coalesce($3, status) = 'active'
                             then current_timestamp else started_at
                           end,
          ended_at       = case
                             when coalesce($3, status) in ('done', 'cancelled')
                             then coalesce(ended_at, current_timestamp)
                             else ended_at
                           end
        where id = $1
        returning *
      )
      select
        to_json(execution.*) as stage,
        (select to_json(definition.*) from definition) as definition
      from execution`,
      [
        stageId, title, status, blockedReason, assignedTo ?? null, clearBlocked,
        inputs === null ? null : JSON.stringify(inputs),
        outputs === null ? null : JSON.stringify(outputs),
        inputNote !== undefined, inputNote ?? null,
        outputNote !== undefined, outputNote ?? null,
        estimatedDays !== undefined, estimatedDays ?? null,
        definitionChanged, assignedTo !== undefined,
      ],
    );
    return row ?? null;
  }

  /**
   * Closes a stage and opens what follows it, in one statement. A rerun inserts the same
   * definition at `attempt = max + 1`, so a race collides on `uq_project_stages_attempt`.
   * The next-phase check reads the statement's snapshot, where the stage being closed is
   * still open, so it excludes that stage by id.
   *
   * @param {number} stageId
   * @param {{ status?: string, rerun?: boolean }} input
   * @returns {Promise<{ stage: object, reopened: object[], opened: object[] }>}
   */
  async advanceStage(stageId, { status = 'done', rerun = false } = {}) {
    const rows = await this.#rows(
      `with closed as (
        update project_stages
          set status = $2, ended_at = coalesce(ended_at, current_timestamp)
        where id = $1
        returning *
      ),
      place as (
        select fs.phase_id, fp.project_id, fp.seq as phase_seq
        from closed
        join flow_stages fs on fs.id = closed.flow_stage_id
        join flow_phases fp on fp.id = fs.phase_id
      ),
      rerun as (
        insert into project_stages (flow_stage_id, attempt, status, assigned_to, started_at)
        select
          closed.flow_stage_id,
          (select max(ps.attempt) from project_stages ps
            where ps.flow_stage_id = closed.flow_stage_id) + 1,
          'active', closed.assigned_to, current_timestamp
        from closed
        where $3::boolean
        returning *
      ),
      next_phase as (
        select min(fp.seq) as seq
        from place
        join flow_phases fp on fp.project_id = place.project_id and fp.seq > place.phase_seq
        join flow_stages fs on fs.phase_id = fp.id
        join project_stages ps on ps.flow_stage_id = fs.id and ps.status = 'pending'
        where not $3::boolean and $2::text = 'done'
          and not exists (
            select 1
            from flow_stages sibling
            join project_stages sp on sp.flow_stage_id = sibling.id
            where sibling.phase_id = place.phase_id
              and sp.id <> $1
              and sp.status in ('pending', 'active', 'waiting_external')
          )
      ),
      advanced as (
        update project_stages ps
          set status = 'active', started_at = coalesce(ps.started_at, current_timestamp)
        from flow_stages fs, flow_phases fp, place, next_phase
        where fs.id = ps.flow_stage_id
          and fp.id = fs.phase_id
          and fp.project_id = place.project_id
          and fp.seq = next_phase.seq
          and ps.status = 'pending'
        returning ps.*
      )
      select 'closed' as kind, to_json(closed.*) as row from closed
      union all
      select 'reopened' as kind, to_json(rerun.*) as row from rerun
      union all
      select 'opened' as kind, to_json(advanced.*) as row from advanced`,
      [stageId, status, rerun],
    );

    return {
      stage: rows.find((r) => r.kind === 'closed')?.row ?? null,
      reopened: rows.filter((r) => r.kind === 'reopened').map((r) => r.row),
      opened: rows.filter((r) => r.kind === 'opened').map((r) => r.row),
    };
  }

  async createApproval({ projectStageId, decision, approverUserId, comment = null, evidenceFileId = null }) {
    const [row] = await this.#rows(
      `insert into approvals (
        project_stage_id, decision, approver_user_id, comment, evidence_file_id
      )
      values ($1, $2, $3, $4, $5::bigint)
      returning *`,
      [projectStageId, decision, approverUserId, comment, evidenceFileId],
    );
    return row;
  }

  async listApprovals(stageId) {
    return this.#rows(
      `select v.*, u.full_name as approver_name
      from approvals v
      left join users u on u.id = v.approver_user_id
      where v.project_stage_id = $1
      order by v.decided_at, v.id`,
      [stageId],
    );
  }

  /**
   *  One row per key per project; a correction is an UPDATE that moves the provenance with it.
   */
  async upsertFieldValue(projectId, { key, value, producedByStageId = null }) {
    const [row] = await this.#rows(
      `insert into project_field_values (project_id, key, value, produced_by_stage_id)
      values ($1, $2, $3, $4::bigint)
      on conflict (project_id, key) do update
        set value = excluded.value,
            produced_by_stage_id = coalesce(excluded.produced_by_stage_id, project_field_values.produced_by_stage_id),
            updated_at = current_timestamp
      returning *`,
      [projectId, key, value, producedByStageId],
    );
    return row;
  }

  async listFieldValues(projectId) {
    return this.#rows(
      `select * from project_field_values where project_id = $1 order by key`,
      [projectId],
    );
  }

  async deleteFieldValue(projectId, key) {
    const [row] = await this.#rows(
      `delete from project_field_values where project_id = $1 and key = $2 returning *`,
      [projectId, key],
    );
    return row ?? null;
  }

  /** Points a registered book at a format version and stores how its columns feed it. */
  async setSheetMapping(sheetId, { schemaVersionId, columnMap }) {
    const [row] = await this.#rows(
      `update sheets
        set schema_version_id = $2, column_map = $3::jsonb
      where id = $1 and deleted_at is null
      returning *`,
      [sheetId, schemaVersionId, JSON.stringify(columnMap)],
    );
    return row ?? null;
  }

  /** Back to registered-but-unmapped, which is what an empty map and a null version mean. */
  async clearSheetMapping(sheetId) {
    const [row] = await this.#rows(
      `update sheets
        set schema_version_id = null, column_map = '{}'::jsonb
      where id = $1 and deleted_at is null
      returning *`,
      [sheetId],
    );
    return row ?? null;
  }

  async createSheetImport({ sheetId, runBy = null }) {
    const [row] = await this.#rows(
      `insert into sheet_imports (sheet_id, run_by)
      values ($1, $2::bigint)
      returning *`,
      [sheetId, runBy],
    );
    return row;
  }

  /** Closes the run with its counts. `errors` is [{ index, message }]. */
  async finishSheetImport(importId, {
    rowsRead = 0, rowsCreated = 0, rowsSkipped = 0, rowsFailed = 0, rowsFlagged = 0, errors = [],
  }) {
    const [row] = await this.#rows(
      `update sheet_imports set
        finished_at  = current_timestamp,
        rows_read    = $2,
        rows_created = $3,
        rows_skipped = $4,
        rows_failed  = $5,
        rows_flagged = $6,
        errors       = $7::jsonb
      where id = $1
      returning *`,
      [importId, rowsRead, rowsCreated, rowsSkipped, rowsFailed, rowsFlagged, JSON.stringify(errors)],
    );
    return row ?? null;
  }

  async listSheetImports(sheetId, limit = 20) {
    return this.#rows(
      `select i.*, u.full_name as run_by_name
      from sheet_imports i
      left join users u on u.id = i.run_by
      where i.sheet_id = $1
      order by i.started_at desc, i.id desc
      limit $2`,
      [sheetId, limit],
    );
  }

  /** How far the last import got, for the next one to say "since when" (RF-MIG-02). */
  async markSheetImported(sheetId) {
    const [row] = await this.#rows(
      `update sheets
        set last_imported_at = current_timestamp
      where id = $1
      returning *`,
      [sheetId],
    );
    return row ?? null;
  }

  /**
   * The requester strings already in use, for the autocomplete that keeps a person from
   * inventing a fifth spelling. Distinct across requests and projects, prefix-matched so
   * the index on lower(requester) is usable.
   */
  async listRequesters({ q = null, limit = 20 } = {}) {
    return this.#rows(
      `select requester, count(*)::int as uses
      from (
        select requester from requests where requester is not null and deleted_at is null
        union all
        select requester from projects where requester is not null and deleted_at is null
      ) used
      where $1::text is null or lower(requester) like lower($1) || '%'
      group by requester
      order by count(*) desc, requester
      limit $2`,
      [q, limit],
    );
  }

  /**
   * The catalogue an area works with: its own rows plus the global ones. Without an area,
   * the global catalogue alone.
   */
  async listStatuses({ areaId = null, includeInactive = false } = {}) {
    return this.#rows(
      `select
        s.id, s.area_id, s.code, s.label, s.sort_order, s.is_terminal, s.is_active,
        a.name as area_name,
        (select count(*)::int from projects p where p.status_id = s.id) as project_count,
        (select count(*)::int from requests r where r.status_id = s.id) as request_count
      from statuses s
      left join areas a on a.id = s.area_id
      where (s.area_id is null or s.area_id = $1::bigint)
        and ($2 or s.is_active)
      order by s.area_id nulls first, s.sort_order, s.id`,
      [areaId, includeInactive],
    );
  }

  async getStatus(statusId) {
    const [row] = await this.#rows(
      `select
        s.id, s.area_id, s.code, s.label, s.sort_order, s.is_terminal, s.is_active,
        a.name as area_name
      from statuses s
      left join areas a on a.id = s.area_id
      where s.id = $1`,
      [statusId],
    );
    return row ?? null;
  }

  /**
   *  A code in one catalogue. `areaId` null looks in the global one, matching the two partial indexes.
   */
  async findStatusByCode(code, areaId = null) {
    const [row] = await this.#rows(
      `select id, area_id, code, label, sort_order, is_terminal, is_active
      from statuses
      where code = $1
        and (($2::bigint is null and area_id is null) or area_id = $2::bigint)
      limit 1`,
      [code, areaId],
    );
    return row ?? null;
  }

  async createStatus({
    areaId = null,
    code,
    label,
    sortOrder = 0,
    isTerminal = false,
  }) {
    const [row] = await this.#rows(
      `insert into statuses (area_id, code, label, sort_order, is_terminal)
      values ($1, $2, $3, $4, $5)
      returning id, area_id, code, label, sort_order, is_terminal, is_active`,
      [areaId, code, label, sortOrder, isTerminal],
    );
    return row;
  }

  async updateStatus(
    statusId,
    { label = null, sortOrder = null, isTerminal = null, isActive = null },
  ) {
    const [row] = await this.#rows(
      `update statuses
        set label       = coalesce($2, label),
            sort_order  = coalesce($3, sort_order),
            is_terminal = coalesce($4, is_terminal),
            is_active   = coalesce($5, is_active)
      where id = $1
      returning id, area_id, code, label, sort_order, is_terminal, is_active`,
      [statusId, label, sortOrder, isTerminal, isActive],
    );
    return row ?? null;
  }

  /** Deactivates: the rows are referenced by requests and projects, so they never leave. */
  async deactivateStatus(statusId) {
    const [row] = await this.#rows(
      `update statuses
        set is_active = false
      where id = $1
      returning id, area_id, code, label, sort_order, is_terminal, is_active`,
      [statusId],
    );
    return row ?? null;
  }

  async getDataType(code) {
    const [row] = await this.#rows(
      `select
        id,
        code,
        name,
        base_type,
        properties,
        is_active,
        created_at
      from data_types
      where code = $1`,
      [code],
    );

    return row ?? null;
  }

  async getDataTypes() {
    return this.#rows(
      `select
        id,
        code,
        name,
        base_type,
        properties,
        is_active,
        created_at
      from data_types
      where is_active = true
      order by name, id`,
    );
  }

  /**
   * CREATE
   * Crea un schema y su primera versión.
   * El schema almacena la identidad estable, mientras que la versión almacena la definición JSON de sus campos.
   */

  async createSchema({ code, name, fields, publishedBy = null }) {
    const [row] = await this.#rows(
      `with created_schema as(
        insert into schemas (code, name)
        values($1, $2)
        returning id, code, name, is_active, created_at
      ),
      created_version as (
        insert into schema_versions(
          schema_id,
          version, 
          fields,
          published_by
        )
        select
          created_schema.id,
          1,
          $3::jsonb,
          $4::bigint
        from created_schema
        returning 
          id, 
          schema_id, 
          version, 
          fields, 
          published_at, 
          published_by
      )
      select
        s.id,
        s.code,
        s.name,
        s.is_active,
        s.created_at,
        v.id as schema_version_id,
        v.version,
        v.fields,
        v.published_at,
        v.published_by
      from created_schema s
      join created_version v
        on v.schema_id = s.id`,
      [code, name, JSON.stringify(fields), publishedBy],
    );

    return row;
  }

  /**
   * READ
   * Obtiene un schema con su última versión.
   */
  async getSchema(schemaId) {
    const [row] = await this.#rows(
      `select
        s.id,
        s.code,
        s.name,
        s.is_active,
        s.created_at,
        v.id as schema_version_id,
        v.version,
        v.fields,
        v.published_at,
        v.published_by
      from schemas s
      left join lateral (
        select
          id, version, fields, published_at, published_by
        from schema_versions
        where schema_id = s.id
        order by version desc
        limit 1
      ) v on true
      where s.id = $1`,
      [schemaId],
    );
    return row ?? null;
  }

  async getSchemas() {
    return this.#rows(
      `select
        s.id,
        s.code,
        s.name,
        s.is_active,
        s.created_at,
        v.id as schema_version_id,
        v.version,
        v.fields,
        v.published_at,
        v.published_by,
        pu.full_name as published_by_name,
        -- What publishing a version would affect, said in this format's own numbers: the
        -- requests already captured with one of its versions keep being read with theirs, and
        -- a workbook stays mapped to the version it names until somebody remaps it.
        (select count(*) from requests r
          join schema_versions rv on rv.id = r.schema_version_id
          where rv.schema_id = s.id and r.deleted_at is null)::int as request_count,
        (select count(*) from sheets sh
          join schema_versions shv on shv.id = sh.schema_version_id
          where shv.schema_id = s.id and sh.deleted_at is null)::int as sheet_count,
        (select count(*) from form_links fl
          where fl.schema_id = s.id and fl.revoked_at is null
            and fl.token_enc is not null)::int as link_count
      from schemas s
      left join lateral (
        select
          id, version, fields, published_at, published_by
        from schema_versions
        where schema_id = s.id
        order by version desc
        limit 1
      ) v on true
      left join users pu on pu.id = v.published_by
      order by s.name, s.id`,
    );
  }

  /**
   * UPDATE
   * Crea una NUEVA versión de un schema existente
   */

  async createSchemaVersion(schemaId, { fields, publishedBy = null }) {
    const [row] = await this.#rows(
      `insert into schema_versions(
        schema_id,
        version, 
        fields,
        published_by
      )
      select
        $1,
        coalesce(max(version), 0) + 1,
        $2::jsonb,
        $3::bigint
      from schema_versions
      where schema_id = $1
      returning
        id,
        schema_id,
        version, 
        fields,
        published_at,
        published_by`,
      [schemaId, JSON.stringify(fields), publishedBy],
    );

    return row;
  }

  /**
   * DELETE
   * Desactiva un schema
   */

  async desactivateSchema(schemaId) {
    const [row] = await this.#rows(
      `update schemas
        set is_active = false
      where id = $1
      returning
        id,
        code, 
        name,
        is_active,
        created_at`,
      [schemaId],
    );

    return row ?? null;
  }

  /**
   * Clones a schema: a new identity whose version 1 carries the LATEST version's fields of
   * the source, in one statement. `null` when the source does not exist or has no version.
   */
  async cloneSchema(sourceId, { code, name, publishedBy = null }) {
    const [row] = await this.#rows(
      `with source as (
        select fields
        from schema_versions
        where schema_id = $1
        order by version desc
        limit 1
      ),
      created_schema as (
        insert into schemas (code, name)
        select $2, $3 from source
        returning id, code, name, is_active, created_at
      ),
      created_version as (
        insert into schema_versions (schema_id, version, fields, published_by)
        select created_schema.id, 1, source.fields, $4::bigint
        from created_schema, source
        returning id, schema_id, version, fields, published_at, published_by
      )
      select
        s.id, s.code, s.name, s.is_active, s.created_at,
        v.id as schema_version_id, v.version, v.fields, v.published_at, v.published_by
      from created_schema s
      join created_version v on v.schema_id = s.id`,
      [sourceId, code, name, publishedBy],
    );
    return row ?? null;
  }

  /** Every version of a schema, newest first. */
  async getSchemaVersions(schemaId) {
    return this.#rows(
      `select id, schema_id, version, fields, published_at, published_by
      from schema_versions
      where schema_id = $1
      order by version desc`,
      [schemaId],
    );
  }

  /** One version by its own id, with the identity it belongs to. */
  async getSchemaVersion(versionId) {
    const [row] = await this.#rows(
      `select
        v.id, v.schema_id, v.version, v.fields, v.published_at, v.published_by,
        s.code as schema_code, s.name as schema_name, s.is_active as schema_is_active
      from schema_versions v
      join schemas s on s.id = v.schema_id
      where v.id = $1`,
      [versionId],
    );
    return row ?? null;
  }

  /**
   *  The newest version of a schema, or null. Used wherever "the schema" means its current shape.
   */
  async getLatestSchemaVersion(schemaId) {
    const [row] = await this.#rows(
      `select
        v.id, v.schema_id, v.version, v.fields, v.published_at, v.published_by,
        s.code as schema_code, s.name as schema_name, s.is_active as schema_is_active
      from schema_versions v
      join schemas s on s.id = v.schema_id
      where v.schema_id = $1
      order by v.version desc
      limit 1`,
      [schemaId],
    );
    return row ?? null;
  }

  /**
   * The field vocabulary: every key ever published in a format, with its most recent definition and
   * where it is used, plus the keys registered in `field_keys` that no format declares
   * (`source` says which).
   */
  async listFieldKeys() {
    return this.#rows(
      `with campos as (
        select
          f->>'code' as key,
          f->>'name' as name,
          f->>'type' as type,
          coalesce(f->>'note', '') as note,
          v.schema_id, v.published_at, v.id as version_id
        from schema_versions v
        cross join lateral (
          select value as f from jsonb_array_elements(coalesce(v.fields->'deliverables', '[]'::jsonb))
          union all
          select value as f from jsonb_array_elements(coalesce(v.fields->'information', '[]'::jsonb))
        ) campo
        where f->>'code' is not null
      ),
      ultima as (
        select distinct on (key) key, name, type, note
        from campos
        order by key, published_at desc, version_id desc
      )
      select
        u.key, u.name, u.type, u.note, 'format' as source,
        (select count(distinct c.schema_id) from campos c where c.key = u.key)::int as schema_count,
        (select json_agg(distinct s.name)
           from campos c join schemas s on s.id = c.schema_id
          where c.key = u.key) as schemas
      from ultima u
      union all
      select k.key, k.name, k.type, coalesce(k.note, ''), 'registered', 0, '[]'::json
        from field_keys k
       where not exists (select 1 from ultima u where u.key = k.key)
      order by key`,
    );
  }

  /** Registers a key no format declares; null when it was already registered. */
  async insertFieldKey({ key, name, type, note, createdBy }) {
    const [row] = await this.#rows(
      `insert into field_keys (key, name, type, note, created_by)
       values ($1, $2, $3, $4, $5::bigint)
       on conflict (key) do nothing
       returning key, name, type, coalesce(note, '') as note`,
      [key, name, type, note, createdBy],
    );
    return row ?? null;
  }

  /** Identity-level edit: name and active flag. Versions are never touched. */
  async updateSchema(schemaId, { name, isActive }) {
    const [row] = await this.#rows(
      `update schemas
        set name = coalesce($2, name),
            is_active = coalesce($3, is_active)
      where id = $1
      returning id, code, name, is_active, created_at`,
      [schemaId, name ?? null, isActive ?? null],
    );
    return row ?? null;
  }

  /**
   * The phases and stages of one flow as nested camelCase JSON, ordered. `ownerId` is a SQL
   * expression naming the owner and `ownerColumn` which of the three owners it is, so a
   * template version, a request and the latest version of a template share one reader.
   */
  #phasesJson(ownerId, ownerColumn = 'workflow_version_id') {
    return `coalesce((
      select json_agg(json_build_object(
        'id', fp.id, 'seq', fp.seq, 'name', fp.name,
        'stages', coalesce((
          select json_agg(json_build_object(
            'id', fs.id, 'seq', fs.seq, 'areaId', fs.area_id, 'areaName', a.name,
            'title', fs.title, 'defaultAssigneeId', fs.default_assignee_id,
            'defaultAssigneeName', du.full_name,
            'inputs', fs.input_keys, 'outputs', fs.output_keys,
            'inputNote', fs.input_note, 'outputNote', fs.output_note,
            'estimatedDays', fs.estimated_days
          ) order by fs.seq)
          from flow_stages fs
          join areas a on a.id = fs.area_id
          left join users du on du.id = fs.default_assignee_id
          where fs.phase_id = fp.id
        ), '[]'::json)
      ) order by fp.seq)
      from flow_phases fp
      where fp.${ownerColumn} = ${ownerId}
    ), '[]'::json)`;
  }

  /**
   * The CTEs that write a flow from one jsonb parameter into the owner a preceding CTE names
   * (`ownerCte`, whose `id` goes in `ownerColumn`). Phases and stages take their order from
   * their position in the arrays.
   */
  #publishCtes(phasesParam, ownerCte = 'created_version', ownerColumn = 'workflow_version_id') {
    return `phase_input as (
        select p.ord::int as seq, p.value->>'name' as name, p.value->'stages' as stages
        from jsonb_array_elements(${phasesParam}::jsonb) with ordinality as p(value, ord)
      ),
      phases_inserted as (
        insert into flow_phases (${ownerColumn}, seq, name)
        select ${ownerCte}.id, pi.seq, pi.name
        from ${ownerCte}, phase_input pi
        returning id, seq
      ),
      stages_inserted as (
        insert into flow_stages (
          phase_id, seq, area_id, title, default_assignee_id, input_keys, output_keys,
          input_note, output_note, estimated_days
        )
        select
          ph.id, s.ord::int, (s.value->>'areaId')::bigint, s.value->>'title',
          (s.value->>'defaultAssigneeId')::bigint, s.value->'inputs', s.value->'outputs',
          s.value->>'inputNote', s.value->>'outputNote', (s.value->>'estimatedDays')::int
        from phase_input pi
        join phases_inserted ph on ph.seq = pi.seq
        cross join lateral jsonb_array_elements(pi.stages) with ordinality as s(value, ord)
        returning id
      )`;
  }

  /**
   * A template and its version 1, phases and stages included, in one statement. `phases`
   * is the array orchestration normalised: `[{name, stages: [{areaId, title, ...}]}]`.
   */
  async createWorkflow({ code, name, phases, publishedBy = null }) {
    const [row] = await this.#rows(
      `with created as (
        insert into workflows (code, name) values ($1, $2)
        returning *
      ),
      created_version as (
        insert into workflow_versions (workflow_id, version, published_by)
        select created.id, 1, $4::bigint from created
        returning *
      ),
      ${this.#publishCtes('$3')}
      select
        created.*, v.id as workflow_version_id, v.version, v.published_at, v.published_by,
        (select count(*) from phases_inserted)::int as phase_count,
        (select count(*) from stages_inserted)::int as stage_count
      from created, created_version v`,
      [code, name, JSON.stringify(phases), publishedBy],
    );
    return row;
  }

  /**
   * Publishes the next version of a template. Nothing already published is touched: the
   * new content is a new version, numbered `max + 1`, so two publishers racing collide on
   * `uq_workflow_versions_version` rather than on each other.
   */
  async publishWorkflowVersion(workflowId, { phases, publishedBy = null }) {
    const [row] = await this.#rows(
      `with created_version as (
        insert into workflow_versions (workflow_id, version, published_by)
        select $1, coalesce(max(version), 0) + 1, $3::bigint
        from workflow_versions
        where workflow_id = $1
        returning *
      ),
      ${this.#publishCtes('$2')}
      select
        v.*,
        (select count(*) from phases_inserted)::int as phase_count,
        (select count(*) from stages_inserted)::int as stage_count
      from created_version v`,
      [workflowId, JSON.stringify(phases), publishedBy],
    );
    return row;
  }

  /**
   * A new template whose version 1 copies the LATEST version of the source, in one statement.
   * A default person who is no longer an active member of the stage's area is dropped from
   * the copy rather than failing it. `null` when the source does not exist or has no version.
   */
  async cloneWorkflow(sourceId, { code, name, publishedBy = null }) {
    const [row] = await this.#rows(
      `with source as (
        select id from workflow_versions
        where workflow_id = $1
        order by version desc
        limit 1
      ),
      created as (
        insert into workflows (code, name)
        select $2, $3 from source
        returning *
      ),
      created_version as (
        insert into workflow_versions (workflow_id, version, published_by)
        select created.id, 1, $4::bigint from created
        returning *
      ),
      source_phases as (
        select fp.* from flow_phases fp, source where fp.workflow_version_id = source.id
      ),
      phases_inserted as (
        insert into flow_phases (workflow_version_id, seq, name)
        select created_version.id, sp.seq, sp.name
        from created_version, source_phases sp
        returning id, seq
      ),
      stages_inserted as (
        insert into flow_stages (
          phase_id, seq, area_id, title, default_assignee_id, input_keys, output_keys,
          input_note, output_note, estimated_days
        )
        select
          ph.id, fs.seq, fs.area_id, fs.title,
          case when exists (
            select 1 from area_members m
            join users u on u.id = m.user_id
            where m.area_id = fs.area_id and m.user_id = fs.default_assignee_id
              and u.deleted_at is null
          ) then fs.default_assignee_id end,
          fs.input_keys, fs.output_keys, fs.input_note, fs.output_note, fs.estimated_days
        from source_phases sp
        join phases_inserted ph on ph.seq = sp.seq
        join flow_stages fs on fs.phase_id = sp.id
        returning id
      )
      select
        created.*, v.id as workflow_version_id, v.version, v.published_at, v.published_by,
        (select count(*) from phases_inserted)::int as phase_count,
        (select count(*) from stages_inserted)::int as stage_count
      from created, created_version v`,
      [sourceId, code, name, publishedBy],
    );
    return row ?? null;
  }

  /** Every template with a summary of its latest version, by name. */
  async listWorkflows() {
    return this.#rows(
      `select
        w.*, v.id as workflow_version_id, v.version, v.published_at, v.published_by,
        pu.full_name as published_by_name,
        (select count(*) from flow_phases fp
          where fp.workflow_version_id = v.id)::int as phase_count,
        (select count(*) from flow_phases fp join flow_stages fs on fs.phase_id = fp.id
          where fp.workflow_version_id = v.id)::int as stage_count
      from workflows w
      left join lateral (
        select * from workflow_versions
        where workflow_id = w.id
        order by version desc
        limit 1
      ) v on true
      left join users pu on pu.id = v.published_by
      order by w.name, w.id`,
    );
  }

  /** One template with its latest version's phases and stages. */
  async getWorkflow(workflowId) {
    const [row] = await this.#rows(
      `select
        w.*, v.id as workflow_version_id, v.version, v.published_at, v.published_by,
        pu.full_name as published_by_name,
        ${this.#phasesJson('v.id')} as phases
      from workflows w
      left join lateral (
        select * from workflow_versions
        where workflow_id = w.id
        order by version desc
        limit 1
      ) v on true
      left join users pu on pu.id = v.published_by
      where w.id = $1`,
      [workflowId],
    );
    return row ?? null;
  }

  /** Every version of a template, newest first, without their content. */
  async listWorkflowVersions(workflowId) {
    return this.#rows(
      `select
        v.*, pu.full_name as published_by_name,
        (select count(*) from flow_phases fp
          where fp.workflow_version_id = v.id)::int as phase_count,
        (select count(*) from flow_phases fp join flow_stages fs on fs.phase_id = fp.id
          where fp.workflow_version_id = v.id)::int as stage_count
      from workflow_versions v
      left join users pu on pu.id = v.published_by
      where v.workflow_id = $1
      order by v.version desc`,
      [workflowId],
    );
  }

  /** One version, whichever it is, with its template's identity and its content. */
  async getWorkflowVersion(versionId) {
    const [row] = await this.#rows(
      `select
        v.*, w.code, w.name, w.is_active, pu.full_name as published_by_name,
        ${this.#phasesJson('v.id')} as phases
      from workflow_versions v
      join workflows w on w.id = v.workflow_id
      left join users pu on pu.id = v.published_by
      where v.id = $1`,
      [versionId],
    );
    return row ?? null;
  }

  /** Only `name` and `is_active` change; the code is what a clone or a project named. */
  async updateWorkflow(workflowId, { name = null, isActive = null }) {
    const [row] = await this.#rows(
      `update workflows
        set name = coalesce($2, name),
            is_active = coalesce($3::boolean, is_active)
      where id = $1
      returning *`,
      [workflowId, name, isActive],
    );
    return row ?? null;
  }

  /** Deactivates a template; its versions stay readable. */
  async deactivateWorkflow(workflowId) {
    const [row] = await this.#rows(
      `update workflows set is_active = false where id = $1 returning *`,
      [workflowId],
    );
    return row ?? null;
  }

  /**
   * Replaces a request's whole flow in one statement: its old phases go (their stages
   * cascade) and the new ones come either from `phases` -- a flow designed for it, in the
   * template shape -- or from a copy of the template version `sourceVersionId`, whose id is
   * recorded in `requests.workflow_version_id`. Only an unconverted, live request is touched;
   * `found` says whether it was.
   */
  async setRequestFlow(requestId, { phases = null, sourceVersionId = null }) {
    const fromTemplate = sourceVersionId !== null;
    const version = fromTemplate ? '$2' : '$3';
    const [row] = await this.#rows(
      `with target as (
        select id from requests
        where id = $1 and deleted_at is null and project_id is null
      ),
      cleared as (
        delete from flow_phases where request_id = (select id from target)
        returning id
      ),
      recorded as (
        update requests set workflow_version_id = ${version}::bigint
        where id = (select id from target)
        returning id
      ),
      -- A data-modifying CTE nobody reads runs after the main query, so the new phases would be
      -- inserted before the old ones are deleted and collide on (request_id, seq). Reading
      -- \`cleared\` here makes the delete run first.
      ready as (
        select target.id from target where (select count(*) from cleared) >= 0
      ),
      ${fromTemplate
        ? `source_phases as (
        select fp.* from flow_phases fp where fp.workflow_version_id = ${version}::bigint
      ),
      phases_inserted as (
        insert into flow_phases (request_id, seq, name)
        select ready.id, sp.seq, sp.name
        from ready, source_phases sp
        returning id, seq
      ),
      stages_inserted as (
        insert into flow_stages (
          phase_id, seq, area_id, title, default_assignee_id, input_keys, output_keys,
          input_note, output_note, estimated_days
        )
        select
          ph.id, fs.seq, fs.area_id, fs.title, fs.default_assignee_id, fs.input_keys,
          fs.output_keys, fs.input_note, fs.output_note, fs.estimated_days
        from source_phases sp
        join phases_inserted ph on ph.seq = sp.seq
        join flow_stages fs on fs.phase_id = sp.id
        returning id
      )`
        : this.#publishCtes('$2', 'ready', 'request_id')}
      select
        (select count(*) from target)::int as found,
        (select count(*) from phases_inserted)::int as phase_count,
        (select count(*) from stages_inserted)::int as stage_count`,
      fromTemplate
        ? [requestId, sourceVersionId]
        : [requestId, JSON.stringify(phases), null],
    );
    return row;
  }

  /** Removes a request's flow; `workflow_version_id` goes with it. */
  async clearRequestFlow(requestId) {
    const [row] = await this.#rows(
      `with cleared as (
        delete from flow_phases where request_id = $1 returning id
      ),
      recorded as (
        update requests set workflow_version_id = null where id = $1 returning id
      )
      select (select count(*) from cleared)::int as phase_count`,
      [requestId],
    );
    return row;
  }

  /**
   * For each of these requests, whether it owns a flow, and the areas of its first phase and
   * of the whole flow. What conversion and the status check need, in one read.
   */
  async getRequestFlowAreas(requestIds) {
    return this.#rows(
      `select
        fp.request_id,
        array_agg(distinct fs.area_id) as area_ids,
        array_agg(distinct fs.area_id) filter (
          where fp.seq = (select min(seq) from flow_phases where request_id = fp.request_id)
        ) as first_phase_area_ids
      from flow_phases fp
      join flow_stages fs on fs.phase_id = fp.id
      where fp.request_id = any(coalesce($1::bigint[], '{}'::bigint[]))
      group by fp.request_id`,
      [this.#idArray(requestIds)],
    );
  }

  /** The one row, with who last saved it, or null when the registration lives in .env. */
  async getMicrosoftApp() {
    const [row] = await this.#rows(
      `select a.*, u.full_name as updated_by_name
         from microsoft_app a
         left join users u on u.id = a.updated_by
        where a.id = 1`,
      [],
    );
    return row ?? null;
  }

  /**
   * Creates or replaces the registration. `clientSecretEnc` null keeps the stored secret,
   * which is how a form that never shows the secret can save the other two fields.
   *
   * @param {{ tenantId: string, clientId: string, clientSecretEnc: Buffer | null,
   *   updatedBy: number | null }} app
   * @returns {Promise<object | null>} The row, or null when there was no secret to keep.
   */
  async setMicrosoftApp({ tenantId, clientId, clientSecretEnc, updatedBy }) {
    const [row] = await this.#rows(
      `insert into microsoft_app (id, tenant_id, client_id, client_secret_enc, updated_by)
       values (1, $1, $2,
               coalesce($3::bytea, (select client_secret_enc from microsoft_app where id = 1)),
               $4::bigint)
       on conflict (id) do update
         set tenant_id         = excluded.tenant_id,
             client_id         = excluded.client_id,
             client_secret_enc = excluded.client_secret_enc,
             updated_at        = current_timestamp,
             updated_by        = excluded.updated_by
       returning *`,
      [tenantId, clientId, clientSecretEnc, updatedBy],
    );
    return row ?? null;
  }

  /** @returns {Promise<object | null>} The row that was removed, or null. */
  async deleteMicrosoftApp() {
    const [row] = await this.#rows(
      `delete from microsoft_app where id = 1 returning *`,
      [],
    );
    return row ?? null;
  }

  /**
   * Records a delegated grant, or replaces the token when this user reconnects the same
   * account. The upsert targets the partial unique index, so a revoked row for the same
   * pair is left as history and a fresh live row is written beside it.
   *
   * @param {{ userId: number, msObjectId: string, tenantId: string, email: string | null,
   *   displayName: string | null, refreshTokenEnc: Buffer, scopes: string }} grant
   * @returns {Promise<object>} The live row.
   */
  async createMicrosoftAccount({
    userId,
    msObjectId,
    tenantId,
    email,
    displayName,
    refreshTokenEnc,
    scopes,
  }) {
    const [row] = await this.#rows(
      `insert into microsoft_accounts
         (user_id, ms_object_id, tenant_id, email, display_name, refresh_token_enc, scopes)
       values ($1, $2, $3, $4::varchar, $5::varchar, $6, $7)
       on conflict (user_id, ms_object_id) where revoked_at is null
       do update set tenant_id         = excluded.tenant_id,
                     email             = excluded.email,
                     display_name      = excluded.display_name,
                     refresh_token_enc = excluded.refresh_token_enc,
                     scopes            = excluded.scopes,
                     connected_at      = current_timestamp
       returning *`,
      [
        userId,
        msObjectId,
        tenantId,
        email,
        displayName,
        refreshTokenEnc,
        scopes,
      ],
    );
    return row;
  }

  /** One account, revoked or not, with its owner's name. */
  async getMicrosoftAccount(accountId) {
    const [row] = await this.#rows(
      `select a.*, u.full_name as user_full_name
         from microsoft_accounts a
         join users u on u.id = a.user_id
        where a.id = $1`,
      [accountId],
    );
    return row ?? null;
  }

  /**
   * Accounts, everyone's or one person's, each with how many live books are read with it: a
   * screen that offers to disconnect one has to be able to say what stops working.
   *
   * @param {number | null} userId Null lists them all.
   * @param {boolean} includeRevoked Revoked rows stay, so a book can say which account to
   *   reconnect; the connect flow only wants the live ones.
   */
  async listMicrosoftAccounts(userId = null, includeRevoked = false) {
    return this.#rows(
      `select a.*, u.full_name as user_full_name,
              (select count(*)::int from sheets s
                where s.microsoft_account_id = a.id and s.deleted_at is null) as sheet_count
         from microsoft_accounts a
         join users u on u.id = a.user_id
        where ($2::boolean or a.revoked_at is null)
          and ($1::bigint is null or a.user_id = $1)
        order by a.revoked_at nulls first, a.connected_at desc, a.id desc`,
      [userId, includeRevoked],
    );
  }

  /** Stores the rotated refresh token and stamps the use. */
  async updateMicrosoftRefreshToken(accountId, refreshTokenEnc) {
    const [row] = await this.#rows(
      `update microsoft_accounts
          set refresh_token_enc = $2,
              last_used_at = current_timestamp
        where id = $1 and revoked_at is null
        returning id`,
      [accountId, refreshTokenEnc],
    );
    return row ?? null;
  }

  /** @returns {Promise<object | null>} The row as it was, or null when already revoked. */
  async revokeMicrosoftAccount(accountId) {
    const [row] = await this.#rows(
      `update microsoft_accounts
          set revoked_at = current_timestamp
        where id = $1 and revoked_at is null
        returning *`,
      [accountId],
    );
    return row ?? null;
  }

  /**
   * Registers a workbook. `schema_version_id` and `column_map` are left at their defaults:
   * mapping is a later act (microsoft-accounts migration).
   *
   * @throws {{ code: '23505' }} on uq_sheets_item -- the same table registered twice.
   */
  async createSheet({
    name,
    driveId,
    itemId,
    tableName,
    webUrl,
    microsoftAccountId,
    registeredBy,
  }) {
    const [row] = await this.#rows(
      `insert into sheets
         (name, drive_id, item_id, table_name, web_url, microsoft_account_id, registered_by)
       values ($1, $2, $3, $4::varchar, $5::text, $6, $7::bigint)
       returning *`,
      [
        name,
        driveId,
        itemId,
        tableName,
        webUrl,
        microsoftAccountId,
        registeredBy,
      ],
    );
    return row;
  }

  #sheetSelect = `
    select s.*,
           a.email        as account_email,
           a.display_name as account_display_name,
           a.revoked_at   as account_revoked_at,
           u.full_name    as registered_by_name,
           -- Cuántas filas se marcaron como ya vistas sin importarlas: una pantalla que ofrece
           -- deshacerlo tiene que poder decir cuántas son.
           (select count(*)::int from sheet_row_marks m where m.sheet_id = s.id) as marked_rows,
           -- A qué formato está mapeado, por su nombre: la pantalla dice «Papel institucional
           -- v2», no un id, y un libro puede quedarse en una versión vieja.
           sc.id      as schema_id,
           sc.name    as schema_name,
           sv.version as schema_version,
           -- Cómo salió la última importación, para decirlo en el renglón sin pedir la
           -- historia de cada libro por separado.
           li.rows_created  as last_rows_created,
           li.rows_skipped  as last_rows_skipped,
           li.rows_failed   as last_rows_failed,
           li.finished_at   as last_finished_at
      from sheets s
      join microsoft_accounts a on a.id = s.microsoft_account_id
      left join users u on u.id = s.registered_by
      left join schema_versions sv on sv.id = s.schema_version_id
      left join schemas sc on sc.id = sv.schema_id
      left join lateral (
        select rows_created, rows_skipped, rows_failed, finished_at
          from sheet_imports
         where sheet_id = s.id and finished_at is not null
         order by started_at desc
         limit 1
      ) li on true`;

  async listSheets() {
    return this.#rows(
      `${this.#sheetSelect}
        where s.deleted_at is null
        order by s.created_at desc, s.id desc`,
      [],
    );
  }

  async getSheet(sheetId) {
    const [row] = await this.#rows(
      `${this.#sheetSelect}
        where s.id = $1 and s.deleted_at is null`,
      [sheetId],
    );
    return row ?? null;
  }

  /** Sets or clears the auto-sync interval. Returns the full row, or null when gone. */
  async setSyncInterval(sheetId, minutes) {
    const [row] = await this.#rows(
      `update sheets
        set sync_interval_minutes = $2::smallint
      where id = $1 and deleted_at is null
      returning *`,
      [sheetId, minutes],
    );
    return row ?? null;
  }

  /**
   * Sheets whose sync interval elapsed since their last import. Skips revoked
   * Microsoft accounts and unmapped sheets.
   */
  async listDueSheets(now) {
    return this.#rows(
      `select s.*
         from sheets s
         join microsoft_accounts ma on ma.id = s.microsoft_account_id
        where s.sync_interval_minutes is not null
          and s.schema_version_id is not null
          and s.deleted_at is null
          and ma.revoked_at is null
          and (s.last_imported_at is null
               or s.last_imported_at + make_interval(mins => s.sync_interval_minutes) <= $1)`,
      [now],
    );
  }

  /** Soft delete. Returns the row as it was, or null when there was no live row. */
  async deleteSheet(sheetId) {
    const [row] = await this.#rows(
      `update sheets
          set deleted_at = current_timestamp
        where id = $1 and deleted_at is null
        returning *`,
      [sheetId],
    );
    return row ?? null;
  }

  /**
   * What `userId` may do in a folder. Owning the folder or any ancestor is full control;
   * otherwise the nearest ancestor carrying `folder_areas` rows decides, and the user's best
   * level among their areas there is the answer (DATAMODEL.md, `folder_areas`).
   *
   * @returns {Promise<{found: boolean, owns: boolean, level: 'read'|'write'|null}>}
   */
  async folderAccess(folderId, userId) {
    const [row] = await this.#rows(
      `with recursive chain as (
         select id, parent_id, owner_id, 0 as depth
           from folders
          where id = $1 and deleted_at is null
         union all
         select f.id, f.parent_id, f.owner_id, c.depth + 1
           from folders f
           join chain c on f.id = c.parent_id
          where c.depth < 100
       ),
       granted as (
         select c.depth, fa.area_id, fa.level
           from chain c
           join folder_areas fa on fa.folder_id = c.id
       )
       select
         exists (select 1 from chain) as found,
         exists (select 1 from chain where owner_id = $2::bigint) as owns,
         (select case when bool_or(g.level = 'write') then 'write'
                      when count(*) > 0 then 'read' end
            from granted g
            join area_members am on am.area_id = g.area_id and am.user_id = $2::bigint
           where g.depth = (select min(depth) from granted)) as level`,
      [folderId, userId],
    );
    return row;
  }

  async createFolder({ parentId, name, ownerId }) {
    const [row] = await this.#rows(
      `insert into folders (parent_id, name, owner_id)
       values ($1::bigint, $2, $3)
       returning *`,
      [parentId, name, ownerId],
    );
    return row;
  }

  async getFolder(folderId) {
    const [row] = await this.#rows(
      `select * from folders where id = $1 and deleted_at is null`,
      [folderId],
    );
    return row ?? null;
  }

  /** Every live root: where browsing starts, the same for everyone. */
  async listTopFolders() {
    return this.#rows(
      `select f.*, ${FOLDER_EMPTY}, ${FOLDER_PROJECT}, ${FOLDER_LINKS}
         from folders f
        where f.deleted_at is null and f.parent_id is null
        order by f.name, f.id`,
    );
  }

  async listChildFolders(folderId) {
    return this.#rows(
      `select f.*, ${FOLDER_EMPTY}, ${FOLDER_PROJECT}, ${FOLDER_LINKS}
         from folders f
        where f.parent_id = $1 and f.deleted_at is null
        order by f.name, f.id`,
      [folderId],
    );
  }

  /**
   * The project a folder belongs to: the one whose folder is `folderId` or its nearest ancestor,
   * shaped as FOLDER_PROJECT, or null outside any project.
   */
  async folderProject(folderId) {
    const [row] = await this.#rows(
      `with recursive chain as (
         select id, parent_id, 0 as depth from folders where id = $1
         union all
         select fo.id, fo.parent_id, c.depth + 1
           from folders fo
           join chain c on fo.id = c.parent_id
          where c.depth < 100
       )
       select ${FOLDER_PROJECT}
         from chain c
         join folders f on f.id = c.id
        where exists (select 1 from projects p where p.folder_id = f.id and p.deleted_at is null)
        order by c.depth
        limit 1`,
      [folderId],
    );
    return row?.project ?? null;
  }

  /**
   * Live project folders whose project's key or title matches the ILIKE `pattern`, by key, at
   * most `limit`, each with `project` (as FOLDER_PROJECT) and `path` from its root.
   */
  async searchProjectFolders(pattern, limit) {
    return this.#rows(
      `with recursive hits as (
         select f.id
           from folders f
           join projects p on p.folder_id = f.id and p.deleted_at is null
          where f.deleted_at is null
            and (p.key ilike $1 escape '\\' or p.title ilike $1 escape '\\')
       ),
       chain as (
         select h.id as hit_id, fo.id, fo.parent_id, fo.name, 0 as depth
           from hits h
           join folders fo on fo.id = h.id
         union all
         select c.hit_id, fo.id, fo.parent_id, fo.name, c.depth + 1
           from chain c
           join folders fo on fo.id = c.parent_id and fo.deleted_at is null
          where c.depth < 100
       )
       select f.*, ${FOLDER_PROJECT},
              (select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.depth desc)
                 from chain c
                where c.hit_id = f.id) as path
         from folders f
        where f.id in (select hit_id from chain where parent_id is null)
        order by f.name, f.id
        limit $2`,
      [pattern, limit],
    );
  }

  /**
   * Live files whose name matches the ILIKE `pattern`, by name, at most `limit`. Each carries
   * `path`, its folders top-down as [{id, name}]: from `withinId` when given, leaving out any
   * file not beneath it, else from its root. A file under a deleted folder is left out.
   */
  async searchFiles(pattern, { withinId = null, limit }) {
    return this.#rows(
      `with recursive chain as (
         select fi.id as file_id, fo.id, fo.parent_id, fo.name, 0 as depth
           from files fi
           join folders fo on fo.id = fi.folder_id and fo.deleted_at is null
          where fi.deleted_at is null and fi.name ilike $1 escape '\\'
         union all
         select c.file_id, fo.id, fo.parent_id, fo.name, c.depth + 1
           from chain c
           join folders fo on fo.id = c.parent_id and fo.deleted_at is null
          where c.depth < 100 and c.id is distinct from $2::bigint
       )
       select fi.*,
              (select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.depth desc)
                 from chain c
                where c.file_id = fi.id) as path
         from files fi
        where fi.id in (select file_id from chain
                         where ($2::bigint is null and parent_id is null) or id = $2::bigint)
        order by fi.name, fi.id
        limit $3`,
      [pattern, withinId, limit],
    );
  }

  async listFolderFiles(folderId) {
    return this.#rows(
      `select * from files
        where folder_id = $1 and deleted_at is null
        order by name, id`,
      [folderId],
    );
  }

  /**
   * Renames and/or moves. `parentId` undefined leaves the parent alone; null makes the
   * folder a root. Nothing in storage moves -- the tree is only these rows.
   */
  async updateFolder(folderId, { name = null, parentId }) {
    const [row] = await this.#rows(
      `update folders
          set name = coalesce($2, name),
              parent_id = case when $3 then $4::bigint else parent_id end
        where id = $1 and deleted_at is null
        returning *`,
      [folderId, name, parentId !== undefined, parentId ?? null],
    );
    return row ?? null;
  }

  /** Soft-deletes a folder, everything beneath it and every file in that subtree, at once. */
  async deleteFolder(folderId) {
    const [row] = await this.#rows(
      `with recursive subtree as (
         select id from folders where id = $1 and deleted_at is null
         union all
         select f.id from folders f join subtree s on f.parent_id = s.id
          where f.deleted_at is null
       ),
       gone_files as (
         update files set deleted_at = current_timestamp
          where folder_id in (select id from subtree) and deleted_at is null
         returning id
       ),
       gone as (
         update folders set deleted_at = current_timestamp
          where id in (select id from subtree)
         returning *
       )
       select g.*, (select count(*)::int from gone_files) as files_deleted,
              (select count(*)::int from gone) - 1 as folders_deleted
         from gone g
        where g.id = $1`,
      [folderId],
    );
    return row ?? null;
  }

  /**
   * The grants in force on a folder with none of its own: those of its nearest ancestor that has
   * any, each with that ancestor's `folder_name`; empty when no ancestor has grants.
   */
  async inheritedFolderAreas(folderId) {
    return this.#rows(
      `with recursive chain as (
         select parent_id as id, 1 as depth from folders where id = $1
         union all
         select f.parent_id, c.depth + 1
           from folders f
           join chain c on f.id = c.id
          where c.depth < 100 and f.parent_id is not null
       ),
       nearest as (
         select c.id
           from chain c
          where exists (select 1 from folder_areas fa where fa.folder_id = c.id)
          order by c.depth
          limit 1
       )
       select fa.folder_id, fa.area_id, fa.level, a.name as area_name, fo.name as folder_name
         from folder_areas fa
         join nearest n on n.id = fa.folder_id
         join areas a on a.id = fa.area_id
         join folders fo on fo.id = fa.folder_id
        order by a.name`,
      [folderId],
    );
  }

  async listFolderAreas(folderId) {
    return this.#rows(
      `select fa.folder_id, fa.area_id, fa.level, a.name as area_name
         from folder_areas fa
         join areas a on a.id = fa.area_id
        where fa.folder_id = $1
        order by a.name`,
      [folderId],
    );
  }

  /**
   * Replaces a folder's area grants with `grants` ([{areaId, level}]). Rows not in the new
   * set are deleted and the rest upserted, so no key is both deleted and inserted in the
   * one statement.
   */
  async setFolderAreas(folderId, grants) {
    return this.#rows(
      `with wanted as (
         select (g->>'areaId')::bigint as area_id, g->>'level' as level
           from jsonb_array_elements($2::jsonb) g
       ),
       dropped as (
         delete from folder_areas
          where folder_id = $1 and area_id not in (select area_id from wanted)
       )
       insert into folder_areas (folder_id, area_id, level)
       select $1, area_id, level from wanted
       on conflict (folder_id, area_id) do update set level = excluded.level
       returning *`,
      [folderId, JSON.stringify(grants)],
    );
  }

  async createFile({ folderId, authorId, hash, name, size, mime }) {
    const [row] = await this.#rows(
      `insert into files (folder_id, author_id, hash, name, size, mime)
       values ($1, $2, $3, $4, $5, $6)
       returning *`,
      [folderId, authorId, hash, name, size, mime],
    );
    return row;
  }

  async getFile(fileId) {
    const [row] = await this.#rows(
      `select * from files where id = $1 and deleted_at is null`,
      [fileId],
    );
    return row ?? null;
  }

  /** Renames and/or moves a file. Null leaves that column alone. */
  async updateFile(fileId, { name = null, folderId = null }) {
    const [row] = await this.#rows(
      `update files
          set name = coalesce($2, name),
              folder_id = coalesce($3::bigint, folder_id)
        where id = $1 and deleted_at is null
        returning *`,
      [fileId, name, folderId],
    );
    return row ?? null;
  }

  async deleteFile(fileId) {
    const [row] = await this.#rows(
      `update files set deleted_at = current_timestamp
        where id = $1 and deleted_at is null
        returning *`,
      [fileId],
    );
    return row ?? null;
  }

  async createFolderLink({ tokenHash, folderId, authorizer, expiresAt }) {
    const [row] = await this.#rows(
      `insert into access_tokens (token_hash, folder_id, level, authorizer, expires_at)
       values ($1, $2, 'read', $3, $4::timestamptz)
       returning *`,
      [tokenHash, folderId, authorizer, expiresAt],
    );
    return row;
  }

  /**
   * Every link that still works on a live folder, soonest to expire first, each with its folder's
   * `name`, `project` (as FOLDER_PROJECT) and `path` from its root, top-down as [{id, name}].
   */
  async listWorkingLinks() {
    return this.#rows(
      `with recursive chain as (
         select t.id as link_id, fo.id, fo.parent_id, fo.name, 0 as depth
           from access_tokens t
           join folders fo on fo.id = t.folder_id and fo.deleted_at is null
          where t.revoked_at is null and t.expires_at > current_timestamp
         union all
         select c.link_id, fo.id, fo.parent_id, fo.name, c.depth + 1
           from chain c
           join folders fo on fo.id = c.parent_id and fo.deleted_at is null
          where c.depth < 100
       )
       select t.*, f.name as folder_name, ${FOLDER_PROJECT},
              (select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.depth desc)
                 from chain c
                where c.link_id = t.id) as path
         from access_tokens t
         join folders f on f.id = t.folder_id
        where t.id in (select link_id from chain where parent_id is null)
        order by t.expires_at, t.id`,
    );
  }

  /** Links on a folder that still work: not revoked and not expired. */
  async listFolderLinks(folderId) {
    return this.#rows(
      `select * from access_tokens
        where folder_id = $1 and revoked_at is null and expires_at > current_timestamp
        order by created_at desc, id desc`,
      [folderId],
    );
  }

  async getLink(linkId) {
    const [row] = await this.#rows(`select * from access_tokens where id = $1`, [linkId]);
    return row ?? null;
  }

  async createFormLink({ tokenHash, tokenEnc, schemaId, sheetId = null, createdBy }) {
    const [row] = await this.#rows(
      `insert into form_links (token_hash, token_enc, schema_id, sheet_id, created_by)
       values ($1, $2, $3, $4::bigint, $5)
       returning *`,
      [tokenHash, tokenEnc, schemaId, sheetId, createdBy],
    );
    return row;
  }

  /** A format's links that still work, newest first, each with its book's name. */
  async listFormLinks(schemaId) {
    return this.#rows(
      `select l.*, sh.name as sheet_name, u.full_name as created_by_name,
              (select count(*)::int from requests r
                where r.form_link_id = l.id and r.deleted_at is null) as responses
         from form_links l
         left join sheets sh on sh.id = l.sheet_id and sh.deleted_at is null
         left join users u on u.id = l.created_by
        where l.schema_id = $1 and l.revoked_at is null
        order by l.created_at desc, l.id desc`,
      [schemaId],
    );
  }

  /** A working link by its token's hash: not revoked, on an active format. */
  async resolveFormLink(tokenHash) {
    const [row] = await this.#rows(
      `select l.*, s.name as schema_name, sh.schema_version_id as sheet_version_id
         from form_links l
         join schemas s on s.id = l.schema_id and s.is_active
         left join sheets sh on sh.id = l.sheet_id and sh.deleted_at is null
        where l.token_hash = $1 and l.revoked_at is null`,
      [tokenHash],
    );
    return row ?? null;
  }

  async revokeFormLink(schemaId, linkId) {
    const [row] = await this.#rows(
      `update form_links set revoked_at = current_timestamp
        where id = $2 and schema_id = $1 and revoked_at is null
        returning *`,
      [schemaId, linkId],
    );
    return row ?? null;
  }

  /** Gives a request this folder when it has none. Returns the folder the request ends up with. */
  async setRequestFolder(requestId, folderId) {
    const [row] = await this.#rows(
      `update requests set folder_id = coalesce(folder_id, $2)
        where id = $1 and deleted_at is null
        returning folder_id`,
      [requestId, folderId],
    );
    return row?.folder_id ?? null;
  }

  /** Sets one key of a request's capture, leaving the rest alone. */
  async setRequestDataKey(requestId, key, value) {
    const [row] = await this.#rows(
      `update requests set data = data || jsonb_build_object($2::text, $3::jsonb)
        where id = $1 and deleted_at is null
        returning *`,
      [requestId, key, JSON.stringify(value)],
    );
    return row ?? null;
  }

  async markRequestWritten(requestId) {
    await this.#rows(
      'update requests set sheet_written_at = current_timestamp where id = $1',
      [requestId],
    );
  }

  /**
   * Requests created before `before` that came through a link with a book and whose row is not in
   * it yet.
   */
  async listPendingWriteBacks(before) {
    return this.#rows(
      `select r.id
         from requests r
         join form_links l on l.id = r.form_link_id
         join sheets sh on sh.id = l.sheet_id and sh.deleted_at is null
        where r.sheet_written_at is null and r.deleted_at is null and r.created_at < $1::timestamptz
        order by r.id`,
      [before],
    );
  }

  async getFormLink(linkId) {
    const [row] = await this.#rows('select * from form_links where id = $1', [linkId]);
    return row ?? null;
  }

  /** File id to file name, for writing a `document` value into a sheet. */
  async getFileNames(fileIds) {
    if (fileIds.length === 0) return [];
    return this.#rows(
      'select id, name from files where id = any($1::bigint[])',
      [fileIds],
    );
  }

  async revokeLink(linkId) {
    const [row] = await this.#rows(
      `update access_tokens set revoked_at = current_timestamp
        where id = $1 and revoked_at is null
        returning *`,
      [linkId],
    );
    return row ?? null;
  }

  /** The live folder a working link points at, or null when unknown, revoked, expired or deleted. */
  async resolveFolderLink(tokenHash) {
    const [row] = await this.#rows(
      `select t.id as link_id, t.expires_at, f.*
         from access_tokens t
         join folders f on f.id = t.folder_id and f.deleted_at is null
        where t.token_hash = $1
          and t.revoked_at is null
          and t.expires_at > current_timestamp`,
      [tokenHash],
    );
    return row ?? null;
  }

  /** Whether `folderId` is `rootId` or a live folder somewhere beneath it. */
  async isWithinFolder(folderId, rootId) {
    const [row] = await this.#rows(
      `with recursive chain as (
         select id, parent_id, 0 as depth
           from folders
          where id = $1 and deleted_at is null
         union all
         select f.id, f.parent_id, c.depth + 1
           from folders f
           join chain c on f.id = c.parent_id
          where c.depth < 100 and f.deleted_at is null
       )
       select exists (select 1 from chain where id = $2::bigint) as within`,
      [folderId, rootId],
    );
    return row.within;
  }

  /**
   * Points a project at `folderId` unless it already has one; returns the project's folder id
   * either way, so two callers racing to create it agree on the winner.
   */
  async setProjectFolder(projectId, folderId) {
    const [row] = await this.#rows(
      `update projects set folder_id = coalesce(folder_id, $2::bigint)
        where id = $1
        returning folder_id`,
      [projectId, folderId],
    );
    return row?.folder_id ?? null;
  }

  /**
   * Grants `write` on a project's folder to every area with a stage in the project that has no
   * grant there yet. Existing grants, including a deliberate downgrade to `read`, are kept.
   */
  async addProjectFolderAreas(projectId) {
    return this.#rows(
      `insert into folder_areas (folder_id, area_id, level)
       select distinct p.folder_id, fs.area_id, 'write'
         from projects p
         join flow_phases fp on fp.project_id = p.id
         join flow_stages fs on fs.phase_id = fp.id
        where p.id = $1 and p.folder_id is not null
       on conflict (folder_id, area_id) do nothing
       returning *`,
      [projectId],
    );
  }

  async getRetention() {
    const [row] = await this.#rows(`select * from file_retention`);
    return row;
  }

  /** Each setting left null keeps its value. */
  async setRetention({ months = null, financeMonths = null, financeKeepForever = null }, updatedBy) {
    const [row] = await this.#rows(
      `update file_retention
          set months = coalesce($1::int, months),
              finance_months = coalesce($2::int, finance_months),
              finance_keep_forever = coalesce($3::boolean, finance_keep_forever),
              updated_by = $4::bigint, updated_at = current_timestamp
        returning *`,
      [months, financeMonths, financeKeepForever, updatedBy],
    );
    return row;
  }

  /**
   * Soft-deletes every live file past retention as of `now`, and returns the rows. A file under
   * a project's folder counts from the project's close or archive, so an open project never
   * loses one; a file under no project counts from its upload. A file a finance record points at
   * (`finance_files`) lives `finance_months` instead, or forever with `finance_keep_forever`.
   */
  async expireFiles(now) {
    return this.#rows(
      `with recursive retention as (
         select make_interval(months => months) as span,
                make_interval(months => finance_months) as finance_span,
                finance_keep_forever
           from file_retention
       ),
       project_tree as (
         select f.id, coalesce(p.closed_at, p.archived_at) as ended_at, 0 as depth
           from projects p
           join folders f on f.id = p.folder_id
          where p.deleted_at is null
         union all
         select f.id, t.ended_at, t.depth + 1
           from folders f
           join project_tree t on f.parent_id = t.id
          where t.depth < 100
       ),
       expired as (
         select fi.id
           from files fi
           left join project_tree t on t.id = fi.folder_id
          cross join retention r
          where fi.deleted_at is null
            and case when fi.id in (select file_id from finance_files)
                     then not r.finance_keep_forever
                          and case when t.id is null then fi.created_at
                                   else t.ended_at end + r.finance_span < $1::timestamptz
                     else case when t.id is null then fi.created_at
                               else t.ended_at end + r.span < $1::timestamptz
                end
       )
       update files set deleted_at = $1::timestamptz
        where id in (select id from expired)
       returning *`,
      [now],
    );
  }

  /** Whether any live file row still points at `hash`. */
  async hashInUse(hash) {
    const [row] = await this.#rows(
      `select exists (select 1 from files where hash = $1 and deleted_at is null) as used`,
      [hash],
    );
    return row.used;
  }

  /** Open stages of live projects assigned to `userId`, most urgent project first. */
  async listAssignedStages(userId) {
    return this.#rows(
      `select ${STAGE_COLUMNS}, p.key as project_key, p.title as project_title,
              p.priority as project_priority, p.due_on as project_due_on,
              df.name as delivery_file_name, du.full_name as delivered_by_name
         from ${STAGE_FROM}
         join projects p on p.id = fp.project_id
         left join files df on df.id = ps.delivery_file_id and df.deleted_at is null
         left join users du on du.id = ps.delivered_by
        where ps.assigned_to = $1
          and ps.status in ('pending', 'active', 'waiting_external')
          and ${LIVE_PROJECT}
        order by p.priority desc, p.due_on nulls last, ps.id`,
      [userId],
    );
  }

  /**
   * Delivered stages still waiting for their sign-off (RF-FLW-03), in the areas `userId` leads, or
   * in every area when `userId` is null (coordination). Most urgent project first, never by
   * arrival (RF-FLW-08).
   */
  async listToReview(userId) {
    return this.#rows(
      `select ${STAGE_COLUMNS}, p.key as project_key, p.title as project_title,
              p.priority as project_priority, p.due_on as project_due_on,
              df.name as delivery_file_name, du.full_name as delivered_by_name,
              au.full_name as assigned_to_name
         from ${STAGE_FROM}
         join projects p on p.id = fp.project_id
         left join files df on df.id = ps.delivery_file_id and df.deleted_at is null
         left join users du on du.id = ps.delivered_by
         left join users au on au.id = ps.assigned_to
        where ps.delivered_at is not null
          and ps.status in ('active', 'waiting_external')
          and ${LIVE_PROJECT}
          and ($1::bigint is null
               or exists (select 1 from area_members am
                           where am.area_id = fs.area_id and am.user_id = $1 and am.is_area_leader))
        order by p.priority desc, p.due_on nulls last, ps.delivered_at`,
      [userId],
    );
  }

  /**
   * What `areaId` has to hand out (RF-TSK-01): the open stages of its own with nobody on them,
   * ranked by their project's priority, never by arrival (RF-FLW-08).
   */
  async listUnassigned(areaId) {
    return this.#rows(
      `select ps.id, fs.title, p.priority, p.due_on, p.id as project_id,
              p.key as project_key, p.title as project_title, fp.name as phase_name
         from ${STAGE_FROM}
         join projects p on p.id = fp.project_id
        where fs.area_id = $1 and ps.assigned_to is null
          and ps.status in ('pending', 'active', 'waiting_external') and ${LIVE_PROJECT}
        order by p.priority desc, p.due_on nulls last, ps.id`,
      [areaId],
    );
  }

  /**
   * Each member of `areaIds`, one row per area they belong to, with their open work everywhere,
   * not just in that area: a person's load is theirs, whichever area handed it out (RF-TSK-06,
   * RF-RPT-02). `away_days` counts the days in [from, to] an approved absence covers, read from
   * `absence_availability` and never from `absences` (RF-TSK-07).
   */
  async areaWorkload(areaIds, from, to) {
    if (areaIds.length === 0) return [];
    return this.#rows(
      `select am.area_id, u.id, u.full_name, am.is_area_leader,
              (select count(*)::int from project_stages ps
                 join flow_stages fs on fs.id = ps.flow_stage_id
                 join flow_phases fp on fp.id = fs.phase_id
                 join projects p on p.id = fp.project_id
                where ps.assigned_to = u.id
                  and ps.status in ('pending', 'active', 'waiting_external')
                  and ${LIVE_PROJECT}) as open_stages,
              -- Recurring absences count by their first occurrence only, as the view stores them.
              (select count(distinct day)::int
                 from absence_availability aa
                 cross join generate_series($2::date, $3::date, interval '1 day') day
                where aa.user_id = u.id
                  and (day::date)::timestamp at time zone 'America/Mexico_City' < aa.ends_at
                  and (day::date + 1)::timestamp at time zone 'America/Mexico_City' > aa.starts_at) as away_days,
              (select coalesce(array_agg(distinct to_char(day, 'YYYY-MM-DD')
                                         order by to_char(day, 'YYYY-MM-DD')), '{}')
                 from absence_availability aa
                 cross join generate_series($2::date, $3::date, interval '1 day') day
                where aa.user_id = u.id
                  and (day::date)::timestamp at time zone 'America/Mexico_City' < aa.ends_at
                  and (day::date + 1)::timestamp at time zone 'America/Mexico_City' > aa.starts_at) as away_dates
         from area_members am
         join users u on u.id = am.user_id
        where am.area_id = any($1::bigint[]) and u.deleted_at is null
        order by u.full_name`,
      [areaIds, from, to],
    );
  }

  /** The open stages each of `userIds` is on, in any area, most urgent first (RF-TSK-06). */
  async openStagesOf(userIds) {
    if (userIds.length === 0) return [];
    return this.#rows(
      `select ps.id, ps.status, ps.assigned_to, fs.title, a.name as area_name,
              fp.name as phase_name, p.id as project_id, p.key as project_key,
              p.title as project_title, p.priority, p.due_on
         from ${STAGE_FROM}
         join projects p on p.id = fp.project_id
        where ps.assigned_to = any($1::bigint[])
          and ps.status in ('pending', 'active', 'waiting_external') and ${LIVE_PROJECT}
        order by p.priority desc, p.due_on nulls last, ps.id`,
      [userIds],
    );
  }

  /**
   * The areas whose work `userId` hands out, by name: the ones they lead, or every area when
   * `userId` is null (coordination).
   */
  async areasHandedOutBy(userId) {
    return this.#rows(
      `select a.id, a.name from areas a
        where a.is_active
          and ($1::bigint is null
               or exists (select 1 from area_members am
                           where am.area_id = a.id and am.user_id = $1 and am.is_area_leader))
        order by a.name`,
      [userId],
    );
  }

  /** How many open stages each of `areaIds` still has to hand out, and how many of those are late. */
  async inboxCounts(areaIds) {
    if (areaIds.length === 0) return [];
    return this.#rows(
      `select fs.area_id, count(*)::int as unassigned,
              count(*) filter (where p.due_on < current_date)::int as late
         from ${STAGE_FROM}
         join projects p on p.id = fp.project_id
        where fs.area_id = any($1::bigint[]) and ps.assigned_to is null
          and ps.status in ('pending', 'active', 'waiting_external') and ${LIVE_PROJECT}
        group by fs.area_id`,
      [areaIds],
    );
  }

  /** Records what a stage attempt delivered, replacing any earlier delivery of the same attempt. */
  async setStageDelivery(stageId, { note, fileId, deliveredBy }) {
    const [row] = await this.#rows(
      `update project_stages
          set delivery_note = $2, delivery_file_id = $3::bigint,
              delivered_by = $4::bigint, delivered_at = current_timestamp
        where id = $1
        returning *`,
      [stageId, note, fileId, deliveredBy],
    );
    return row ?? null;
  }

  async setStageAssignee(stageId, userId) {
    const [row] = await this.#rows(
      `update project_stages set assigned_to = $2::bigint where id = $1 returning *`,
      [stageId, userId],
    );
    return row ?? null;
  }
  /**
   * Every occurrence that touches the days `from`..`to` (YYYY-MM-DD, both included) of the events
   * `viewerId` may see (RF-CAL-02): global ones, their own, and those of the areas they belong to
   * and everything below them. A null viewer sees all. Absences are left to `calendarAbsences`,
   * which reads them through the view that hides the reason. A note is narrower: a personal one only
   * to `actorId`, its author, whoever the viewer is; an area one to that area's viewers.
   */
  async calendarEvents({ from, to, viewerId, actorId, areaId = null, userId = null }) {
    return this.#rows(
      `with recursive ${CALENDAR_SCOPE}
       select e.id, o.starts_at, o.ends_at, e.all_day,
              case when ps.id is null then e.title else p.key || ' · ' || fs.title end as title,
              e.description, et.code as type,
              e.rule, e.recurrence_until, e.starts_at as series_starts_at, e.ends_at as series_ends_at,
              e.created_by,
              not exists (select 1 from event_participants ep where ep.event_id = e.id) as is_global,
              ps.id as stage_id, ps.status as stage_status, fp.project_id, p.key as project_key,
              p.title as project_title, p.has_cost, coalesce(${IN_CLOSURE}, false) as in_closure,
              coalesce(fs.area_id, na.id) as area_id, coalesce(a.name, na.name) as area_name,
              ps.assigned_to as user_id, u.full_name as user_name,
              vb.id as booking_id, vb.vehicle_id, vv.name as vehicle_name, vb.kind as booking_kind,
              vb.project_id as booking_project_id, vp.key as booking_project_key, vb.notes as booking_notes,
              vb.booked_by, vu.full_name as booked_by_name
         from occurrences o
         join events e on e.id = o.event_id
         join event_types et on et.id = e.event_type_id
         left join project_stages ps on ps.event_id = e.id
         left join flow_stages fs on fs.id = ps.flow_stage_id
         left join flow_phases fp on fp.id = fs.phase_id
         left join projects p on p.id = fp.project_id
         left join areas a on a.id = fs.area_id
         left join users u on u.id = ps.assigned_to
         left join vehicle_bookings vb on vb.event_id = e.id
         left join vehicles vv on vv.id = vb.vehicle_id
         left join projects vp on vp.id = vb.project_id
         left join users vu on vu.id = vb.booked_by
         left join lateral (
           select na.id, na.name from event_participants ep join areas na on na.id = ep.area_id
            where et.code = 'nota' and ep.event_id = e.id limit 1
         ) na on true
        where et.code <> 'ausencia'
          and (et.code <> 'proyecto' or (ps.id is not null and p.deleted_at is null))
          and (ps.id is null
               or ps.status not in ('pending', 'active', 'waiting_external')
               or (p.closed_at is null and p.archived_at is null))
          and (et.code <> 'nota'
               or e.created_by = $6::bigint
               or (na.id is null and not exists (select 1 from event_participants ep where ep.event_id = e.id))
               or (na.id is not null and ($3::bigint is null or na.id in (select id from viewer_areas))))
          and (not exists (select 1 from event_participants ep where ep.event_id = e.id)
               or exists (select 1 from event_participants ep
                           where ep.event_id = e.id
                             and ($3::bigint is null
                                  or ep.user_id = $3::bigint
                                  or ep.area_id in (select id from viewer_areas)
                                  or ep.user_id in (select user_id from viewer_people))
                             and ($4::bigint is null
                                  or ep.area_id = $4::bigint
                                  or ep.user_id in (select user_id from area_members where area_id = $4::bigint))
                             and ($5::bigint is null or ep.user_id = $5::bigint)))
        order by o.starts_at, e.id`,
      [from, to, viewerId, areaId, userId, actorId],
    );
  }

  /**
   * The live projects due on the days `from`..`to` (RF-CAL-02, «entregas próximas»), read from
   * `projects.due_on` rather than stored as events, so they never go stale. Scoped like
   * `calendarEvents`: a project is the viewer's when they created it or one of its stages is in
   * their areas or theirs.
   */
  async calendarDues({ from, to, viewerId, areaId = null, userId = null }) {
    return this.#rows(
      `with recursive ${CALENDAR_SCOPE}
       select p.id, p.key, p.title, to_char(p.due_on, 'YYYY-MM-DD') as due_on, p.priority, p.has_cost,
              ${IN_CLOSURE} as in_closure
         from projects p
        where ${LIVE_PROJECT}
          and p.due_on between $1::date and $2::date
          and ($3::bigint is null
               or p.created_by = $3::bigint
               or exists (select 1 from ${STAGE_FROM}
                           where fp.project_id = p.id
                             and (fs.area_id in (select id from viewer_areas) or ps.assigned_to = $3::bigint)))
          and ($4::bigint is null
               or exists (select 1 from ${STAGE_FROM} where fp.project_id = p.id and fs.area_id = $4::bigint))
          and ($5::bigint is null
               or exists (select 1 from ${STAGE_FROM} where fp.project_id = p.id and ps.assigned_to = $5::bigint))
        order by p.due_on, p.priority desc`,
      [from, to, viewerId, areaId, userId],
    );
  }

  /**
   * Who is away on the days `from`..`to`, from `absence_availability` only (RF-CAL-05, RF-AUS-12):
   * dates and person, never the reason. Scoped like `calendarEvents`.
   */
  async calendarAbsences({ from, to, viewerId, areaId = null, userId = null }) {
    return this.#rows(
      `with recursive ${CALENDAR_SCOPE}
       select av.event_id as id, o.starts_at, o.ends_at, av.all_day, av.user_id,
              u.full_name as user_name, av.area_id, a.name as area_name
         from absence_availability av
         join occurrences o on o.event_id = av.event_id
         left join users u on u.id = av.user_id
         left join areas a on a.id = av.area_id
        where ($3::bigint is null
               or av.user_id = $3::bigint
               or av.area_id in (select id from viewer_areas)
               or av.user_id in (select user_id from viewer_people))
          and ($4::bigint is null
               or av.area_id = $4::bigint
               or av.user_id in (select user_id from area_members where area_id = $4::bigint))
          and ($5::bigint is null or av.user_id = $5::bigint)
        order by o.starts_at, av.event_id`,
      [from, to, viewerId, areaId, userId],
    );
  }

  /** The closure windows that touch `from`..`to`, or every one when both are null. */
  async listClosures(from = null, to = null) {
    return this.#rows(
      `select ${CLOSURE_COLUMNS} from period_closures
        where $1::date is null or daterange(starts_on, ends_on, '[]') && daterange($1::date, $2::date, '[]')
        order by starts_on`,
      [from, to],
    );
  }

  async insertClosure({ name, startsOn, endsOn, createdBy }) {
    const [row] = await this.#rows(
      `insert into period_closures (name, starts_on, ends_on, created_by)
       values ($1, $2::date, $3::date, $4::bigint)
       returning ${CLOSURE_COLUMNS}`,
      [name, startsOn, endsOn, createdBy],
    );
    return row;
  }

  async updateClosure(closureId, { name, startsOn, endsOn }) {
    const [row] = await this.#rows(
      `update period_closures
          set name = coalesce($2, name), starts_on = coalesce($3::date, starts_on),
              ends_on = coalesce($4::date, ends_on)
        where id = $1
        returning ${CLOSURE_COLUMNS}`,
      [closureId, name, startsOn, endsOn],
    );
    return row ?? null;
  }

  async deleteClosure(closureId) {
    const rows = await this.#rows("delete from period_closures where id = $1 returning id", [closureId]);
    return rows.length > 0;
  }

  /** A global event (no participants) of type `typeCode`; null when the type does not exist. */
  async insertGlobalEvent({ typeCode, title, description, allDay, startsAt, endsAt, rule, until, createdBy }) {
    const [row] = await this.#rows(
      `insert into events (event_type_id, title, description, all_day, starts_at, ends_at, rule,
                           recurrence_until, created_by)
       select id, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7, $8::timestamptz, $9::bigint
         from event_types where code = $1
       returning id`,
      [typeCode, title, description, allDay, startsAt, endsAt, rule, until, createdBy],
    );
    return row ? this.getGlobalEvent(row.id) : null;
  }

  /** A global event, or null when `eventId` is missing or is not one an admin may edit. */
  async getGlobalEvent(eventId) {
    const [row] = await this.#rows(
      `select ${GLOBAL_EVENT_COLUMNS} from ${GLOBAL_EVENT_FROM} where e.id = $1`,
      [eventId],
    );
    return row ?? null;
  }

  /** Changes a global event; a null field keeps its value, except `rule` and `until`, which are set as given. */
  async updateGlobalEvent(eventId, { typeCode, title, description, allDay, startsAt, endsAt, rule, until }) {
    const rows = await this.#rows(
      `update events
          set event_type_id = coalesce((select id from event_types where code = $2), event_type_id),
              title = coalesce($3, title), description = coalesce($4, description),
              all_day = coalesce($5, all_day), starts_at = coalesce($6::timestamptz, starts_at),
              ends_at = coalesce($7::timestamptz, ends_at), rule = $8,
              recurrence_until = $9::timestamptz
        where id = (select e.id from ${GLOBAL_EVENT_FROM} where e.id = $1)
        returning id`,
      [eventId, typeCode, title, description, allDay, startsAt, endsAt, rule, until],
    );
    return rows.length > 0 ? this.getGlobalEvent(eventId) : null;
  }

  async deleteGlobalEvent(eventId) {
    const [row] = await this.#rows(
      `with target as (select e.id from ${GLOBAL_EVENT_FROM} where e.id = $1),
            gone_exceptions as (delete from event_exceptions where event_id in (select id from target)),
            gone_links as (delete from collection_events where event_id in (select id from target))
       delete from events where id in (select id from target) returning id`,
      [eventId],
    );
    return row !== undefined;
  }

  /**
   * A note on the day `day` (YYYY-MM-DD, in Querétaro's time). `scope` says who reads it: its
   * author (`personal`), the members of `areaId` (`area`) or everyone (`global`, no participants).
   */
  async insertNote({ day, text, scope, areaId, authorId }) {
    const [row] = await this.#rows(
      `with made as (
         insert into events (event_type_id, title, all_day, starts_at, ends_at, created_by)
         select id, $2, true,
                $1::date::timestamp at time zone 'America/Mexico_City',
                ($1::date + 1)::timestamp at time zone 'America/Mexico_City',
                $5::bigint
           from event_types where code = 'nota'
         returning id
       ),
       who as (
         insert into event_participants (event_id, user_id, area_id)
         select made.id,
                case when $3 = 'personal' then $5::bigint end,
                case when $3 = 'area' then $4::bigint end
           from made
          where $3 <> 'global'
       )
       select id from made`,
      [day, text, scope, areaId, authorId],
    );
    return this.getNote(row.id);
  }

  /** A note with who wrote it and who it is for, or null when `eventId` is not a note. */
  async getNote(eventId) {
    const [row] = await this.#rows(
      `select e.id, e.title, e.created_by, e.starts_at,
              to_char(e.starts_at at time zone 'America/Mexico_City', 'YYYY-MM-DD') as day,
              (select ep.area_id from event_participants ep where ep.event_id = e.id and ep.area_id is not null limit 1) as area_id,
              exists (select 1 from event_participants ep where ep.event_id = e.id and ep.user_id is not null) as personal
         from events e join event_types et on et.id = e.event_type_id and et.code = 'nota'
        where e.id = $1`,
      [eventId],
    );
    return row ?? null;
  }

  /** Rewrites a note or moves it to another day; a null field keeps its value. */
  async updateNote(eventId, { text, day }) {
    await this.#rows(
      `update events
          set title = coalesce($2, title),
              starts_at = coalesce($3::date::timestamp at time zone 'America/Mexico_City', starts_at),
              ends_at = coalesce(($3::date + 1)::timestamp at time zone 'America/Mexico_City', ends_at)
        where id = $1`,
      [eventId, text, day],
    );
    return this.getNote(eventId);
  }

  async deleteNote(eventId) {
    await this.#rows(
      `with gone_people as (delete from event_participants where event_id = $1),
            gone_exceptions as (delete from event_exceptions where event_id = $1),
            gone_links as (delete from collection_events where event_id = $1)
       delete from events where id = $1`,
      [eventId],
    );
  }
  /**
   * Stores a notification for a live user. A repeated `dedupKey` for the same user is
   * ignored, as is a deleted or missing user: both return null.
   */
  async createNotification({
    userId,
    category,
    type = "generico",
    title,
    message,
    sourceType = null,
    sourceId = null,
    dedupKey = null,
  }) {
    const [row] = await this.#rows(
      `insert into notifications (
         user_id, category, type, title, message,
         source_type, source_id, dedup_key
       )
       select u.id, $2, $3, $4, $5,
              $6::varchar, $7::bigint, $8::varchar
         from users u
        where u.id = $1
          and u.deleted_at is null
       on conflict (user_id, dedup_key)
         where dedup_key is not null
       do nothing
       returning *`,
      [userId, category, type, title, message, sourceType, sourceId, dedupKey],
    );

    return row ?? null;
  }

  /** A user's notifications, newest first. */
  async listNotifications(userId, limit = 50, offset = 0) {
    return this.#rows(
      `select n.id, n.user_id, n.category, n.type, n.title, n.message,
              n.source_type, n.source_id, n.created_at, n.read_at, fp.project_id
         from notifications n
         left join project_stages ps on n.source_type = 'project_stages' and ps.id = n.source_id
         left join flow_stages fs on fs.id = ps.flow_stage_id
         left join flow_phases fp on fp.id = fs.phase_id
        where n.user_id = $1
        order by n.created_at desc, n.id desc
        limit $2 offset $3`,
      [userId, limit, offset],
    );
  }

  /** How many of a user's notifications are unread. */
  async countUnreadNotifications(userId) {
    const [row] = await this.#rows(
      `select count(*)::int as total
         from notifications
        where user_id = $1
          and read_at is null`,
      [userId],
    );

    return row?.total ?? 0;
  }

  /**
   * Marks one notification read. Scoped by `userId`, so nobody marks another user's; null
   * when it is not theirs or was already read.
   */
  async markNotificationAsRead(notificationId, userId) {
    const [row] = await this.#rows(
      `update notifications
          set read_at = current_timestamp
        where id = $1
          and user_id = $2
          and read_at is null
        returning id, user_id, read_at`,
      [notificationId, userId],
    );

    return row ?? null;
  }

  /** Marks every unread notification of a user read, returning how many changed. */
  async markAllNotificationsAsRead(userId) {
    const rows = await this.#rows(
      `update notifications
          set read_at = current_timestamp
        where user_id = $1
          and read_at is null
        returning id`,
      [userId],
    );

    return rows.length;
  }

  /** Deletes notifications older than six months, for the scheduled cleanup. */
  async deleteExpiredNotifications() {
    const [row] = await this.#rows(
      `with deleted as (
         delete from notifications
          where created_at < current_timestamp - interval '6 months'
          returning id
       )
       select count(*)::int as total from deleted`,
    );

    return row?.total ?? 0;
  }

  /**
   * Notifies about one project stage in a single statement. `to` picks the audience -- the
   * stage's assignee, whoever delivered it, the leads of its area, every admin -- and each live
   * user hears once. The message is `lead` + ` la etapa "<stage>" del proyecto "<project>" (<key>)`
   * + `trail`. `exceptUserId` (the actor) is left out. A used `dedupKey` writes nothing.
   *
   * @param {number} stageId
   * @param {{to: {assignee?: boolean, deliverer?: boolean, leads?: boolean, admins?: boolean},
   *   exceptUserId?: number|null, title: string, lead: string, trail: string, dedupKey: string}} spec
   * @returns {Promise<object[]>} the notifications written
   */
  async notifyStage(stageId, { to, exceptUserId = null, title, lead, trail, dedupKey }) {
    return this.#rows(
      `with stage_info as (
         select ps.id, ps.assigned_to, ps.delivered_by, fs.area_id, fs.title as stage_title,
                p.id as project_id, p.key as project_key, p.title as project_title
           from project_stages ps
           join flow_stages fs on fs.id = ps.flow_stage_id
           join flow_phases fp on fp.id = fs.phase_id
           join projects p on p.id = fp.project_id
          where ps.id = $1
            and p.deleted_at is null
       ),
       recipients as (
         select assigned_to as user_id from stage_info where $2::boolean and assigned_to is not null
         union
         select delivered_by from stage_info where $3::boolean and delivered_by is not null
         union
         select am.user_id
           from area_members am
           join stage_info s on s.area_id = am.area_id
          where $4::boolean and am.is_area_leader
         union
         select u.id
           from users u
           join roles r on r.id = u.role_id
          where $5::boolean and r.name = 'admin'
       )
       insert into notifications (
         user_id, category, type, title, message, source_type, source_id, dedup_key
       )
       select u.id, 'alerta', 'proyecto', $7::text,
              $8::text || ' la etapa "' || s.stage_title || '" del proyecto "' || s.project_title
                || '" (' || s.project_key || ')' || $9::text,
              'project_stages', s.id, $10::text
         from recipients rc
         join users u on u.id = rc.user_id and u.deleted_at is null
        cross join stage_info s
        where u.id is distinct from $6::bigint
       on conflict (user_id, dedup_key) where dedup_key is not null do nothing
       returning *, (select project_id from stage_info) as project_id`,
      [
        stageId,
        Boolean(to.assignee),
        Boolean(to.deliverer),
        Boolean(to.leads),
        Boolean(to.admins),
        exceptUserId,
        title,
        lead,
        trail,
        dedupKey,
      ],
    );
  }

  /** RF-EST-10: tells area leads that someone in their area had an absence approved (dates only, no motive). */
  async notifyAbsenceApproval(eventId, userId, { exceptUserId = null, startsAt, endsAt }) {
    return this.#rows(
      `with absent_user as (
         select u.id, u.full_name from users u where u.id = $1
       ),
       recipients as (
         select distinct am.user_id
           from area_members am
           join area_members absent_am on absent_am.area_id = am.area_id
          where absent_am.user_id = $1 and am.is_area_leader and am.user_id <> $1
       )
       insert into notifications (
         user_id, category, type, title, message, source_type, source_id, dedup_key
       )
       select r.user_id, 'alerta', 'ausencia', 'Ausencia aprobada',
              au.full_name || ' estará ausente del '
              || to_char($3::timestamptz at time zone 'America/Mexico_City', 'DD/MM/YYYY')
              || ' al '
              || to_char($4::timestamptz at time zone 'America/Mexico_City', 'DD/MM/YYYY') || '.',
              'absences', $2, 'absence_approved:' || $2
         from recipients r
         cross join absent_user au
         join users u on u.id = r.user_id and u.deleted_at is null
        where r.user_id is distinct from $5::bigint
       on conflict (user_id, dedup_key) where dedup_key is not null do nothing
       returning *`,
      [userId, eventId, startsAt, endsAt, exceptUserId],
    );
  }

  /** Notifies every live holder of `permission` (through their role). No project context. */
  async notifyByPermission({ permission, exceptUserId = null, title, lead, trail, dedupKey, sourceType, sourceId }) {
    return this.#rows(
      `insert into notifications (
         user_id, category, type, title, message, source_type, source_id, dedup_key
       )
       select u.id, 'alerta', 'ausencia', $3::text,
              $4::text || $5::text,
              $6::text, $7::bigint, $8::text
         from users u
         join role_permissions rp on rp.role_id = u.role_id
         join permissions pm on pm.id = rp.permission_id and pm.code = $1::text
        where u.deleted_at is null and u.id is distinct from $2::bigint
       on conflict (user_id, dedup_key) where dedup_key is not null do nothing
       returning *`,
      [permission, exceptUserId, title, lead, trail, sourceType, sourceId, dedupKey],
    );
  }

  /**
   * Today's birthdays, told to every live user, in one statement: the person whose birthday it
   * is gets a greeting, everyone else a heads-up. "Today" is `now` in Querétaro time, and a 29
   * February birthday is told on the 28th in common years. The key is per person and year, so a
   * second run the same day writes nothing.
   *
   * @param {string} now ISO timestamp
   * @returns {Promise<object[]>} the notifications written
   */
  async notifyBirthdays(now) {
    return this.#rows(
      `with today as (
         select ($1::timestamptz at time zone 'America/Mexico_City')::date as d
       ),
       born as (
         select b.id, b.full_name
           from users b, today
          where b.deleted_at is null
            and b.birthday is not null
            and (to_char(b.birthday, 'MM-DD') = to_char(today.d, 'MM-DD')
                 or (to_char(b.birthday, 'MM-DD') = '02-29'
                     and to_char(today.d, 'MM-DD') = '02-28'
                     and today.d = make_date(extract(year from today.d)::int, 3, 1) - 1))
       )
       insert into notifications (
         user_id, category, type, title, message, source_type, source_id, dedup_key
       )
       select r.id, 'calendario', 'birthday',
              case when r.id = born.id then '¡Feliz cumpleaños!' else 'Cumpleaños' end,
              case when r.id = born.id
                   then 'Todo el equipo de Imagen UAQ te desea un feliz cumpleaños.'
                   else 'Hoy es el cumpleaños de ' || born.full_name || '.' end,
              'users', born.id,
              'birthday:' || born.id || ':' || extract(year from today.d)::int
         from born, today, users r
        where r.deleted_at is null
       on conflict (user_id, dedup_key) where dedup_key is not null do nothing
       returning *`,
      [now],
    );
  }

  /**
   * Warns, once per project and expiry date, that a closed or archived project's files are
   * deleted within `days` days -- the same retention expireFiles() applies. Told to the leads of
   * the areas in the project's flow and to every admin. A project with no live files is skipped.
   * Finance files keep their own, longer clock and are not counted.
   * shortcut: nobody is warned before a finance file expires; add a second warning if
   * `finance_months` ever drops to something a person would still be around for.
   *
   * @param {string} now ISO timestamp
   * @param {number} days
   * @returns {Promise<object[]>} the notifications written
   */
  async notifyFilesExpiring(now, days) {
    return this.#rows(
      `with recursive ending as (
         select p.id, p.key, p.folder_id,
                coalesce(p.closed_at, p.archived_at)
                  + (select make_interval(months => months) from file_retention) as expires_at
           from projects p
          where p.deleted_at is null and p.folder_id is not null
       ),
       soon as (
         select * from ending
          where expires_at between $1::timestamptz and $1::timestamptz + make_interval(days => $2::int)
       ),
       tree as (
         select s.id as project_id, s.folder_id, 0 as depth from soon s
         union all
         select t.project_id, f.id, t.depth + 1
           from folders f
           join tree t on f.parent_id = t.folder_id
          where t.depth < 100
       ),
       counted as (
         select t.project_id, count(*)::int as files
           from tree t
           join files fi on fi.folder_id = t.folder_id and fi.deleted_at is null
          where fi.id not in (select file_id from finance_files)
          group by t.project_id
       ),
       recipients as (
         select fp.project_id, am.user_id
           from flow_phases fp
           join flow_stages fs on fs.phase_id = fp.id
           join area_members am on am.area_id = fs.area_id and am.is_area_leader
          where fp.project_id in (select project_id from counted)
         union
         select c.project_id, u.id
           from counted c, users u
           join roles r on r.id = u.role_id
          where r.name = 'admin'
       )
       insert into notifications (
         user_id, category, type, title, message, source_type, source_id, dedup_key
       )
       select u.id, 'recordatorio', 'proyecto', 'Archivos por borrarse',
              c.files || ' archivo(s) del proyecto ' || s.key || ' se borran el '
                || to_char(s.expires_at at time zone 'America/Mexico_City', 'DD/MM/YYYY') || '.',
              'projects', s.id,
              'file-expiry-warning:' || s.id || ':'
                || to_char(s.expires_at at time zone 'America/Mexico_City', 'YYYY-MM-DD')
         from recipients rc
         join counted c on c.project_id = rc.project_id
         join soon s on s.id = rc.project_id
         join users u on u.id = rc.user_id and u.deleted_at is null
       on conflict (user_id, dedup_key) where dedup_key is not null do nothing
       returning *`,
      [now, days],
    );
  }

  /**
   * Notifies every live holder of `permission`, through their role, about a project: the message
   * is `lead` + ` el proyecto "<title>" (<key>)` + `trail`. `exceptUserId` (the actor) is left
   * out. A used `dedupKey` writes nothing.
   *
   * @returns {Promise<object[]>} the notifications written
   */
  async notifyPermission(projectId, { permission, exceptUserId = null, title, lead, trail, dedupKey }) {
    return this.#rows(
      `insert into notifications (
         user_id, category, type, title, message, source_type, source_id, dedup_key
       )
       select u.id, 'alerta', 'proyecto', $4::text,
              $5::text || ' el proyecto "' || p.title || '" (' || p.key || ')' || $6::text,
              'projects', p.id, $7::text
         from projects p
         cross join users u
         join role_permissions rp on rp.role_id = u.role_id
         join permissions pm on pm.id = rp.permission_id and pm.code = $2::text
        where p.id = $1 and p.deleted_at is null
          and u.deleted_at is null and u.id is distinct from $3::bigint
       on conflict (user_id, dedup_key) where dedup_key is not null do nothing
       returning *`,
      [projectId, permission, exceptUserId, title, lead, trail, dedupKey],
    );
  }

  /**
   * Inserts a finance row from `fields` (column to value, columns named by the caller, never by
   * the client) and logs `action` in the same statement. The values travel as one JSON record so
   * Postgres casts each to its column's type; postgrejs would send a string as varchar.
   *
   * @returns {Promise<object>} the new row
   */
  async #financeInsert(table, fields, { action, actorId }) {
    const columns = Object.keys(fields);
    const [row] = await this.#rows(
      `with changed as (
         insert into ${table} (${columns.join(", ")})
         select ${columns.join(", ")} from json_populate_record(null::${table}, $2::json)
         returning *
       ),
       ${loggedChange(action, table, "$1")}
       select * from changed`,
      [actorId, JSON.stringify(fields)],
    );
    return row;
  }

  /**
   * Updates a live finance row from `fields` where `guard` (SQL over alias `x`) still holds, and
   * logs `action` with the row before and after, in one statement.
   *
   * @returns {Promise<object | null>} the updated row, or null when missing or the guard failed
   */
  async #financeUpdate(table, id, fields, { action, actorId, guard = "true" }) {
    const columns = Object.keys(fields);
    const [row] = await this.#rows(
      `with prior as (
         select * from ${table} x
          where x.id = $2 and x.deleted_at is null and ${guard}
       ),
       changed as (
         update ${table} x
            set ${columns.map((column) => `${column} = r.${column}`).join(", ")}
           from prior, json_populate_record(null::${table}, $3::json) r
          where x.id = prior.id
         returning x.*
       ),
       ${loggedChange(action, table, "$1", "(select to_jsonb(prior) from prior)")}
       select * from changed`,
      [actorId, id, JSON.stringify(fields)],
    );
    return row ?? null;
  }

  async createProvider(fields, actorId) {
    return this.#financeInsert("providers", fields, { action: "provider_created", actorId });
  }

  async updateProvider(providerId, fields, actorId) {
    return this.#financeUpdate("providers", providerId, fields, { action: "provider_updated", actorId });
  }

  async deleteProvider(providerId, actorId) {
    return this.#financeUpdate("providers", providerId, { deleted_at: new Date().toISOString() }, {
      action: "provider_deleted",
      actorId,
    });
  }

  async getProvider(providerId) {
    const [row] = await this.#rows(
      `select * from providers where id = $1 and deleted_at is null`,
      [providerId],
    );
    return row ?? null;
  }

  /** Live providers by name, prefix matches first. */
  async listProviders({ q = null, limit = 50 } = {}) {
    return this.#rows(
      `select * from providers
        where deleted_at is null
          and ($1::text is null or lower(name) like '%' || lower($1::text) || '%')
        order by ($1::text is not null and lower(name) like lower($1::text) || '%') desc, name
        limit $2`,
      [q, limit],
    );
  }

  async createQuote(fields, actorId) {
    return this.#financeInsert("quotes", fields, { action: "quote_created", actorId });
  }

  async updateQuote(quoteId, fields, { action = "quote_updated", actorId, guard }) {
    return this.#financeUpdate("quotes", quoteId, fields, { action, actorId, guard });
  }

  async getQuote(quoteId) {
    const [row] = await this.#rows(
      `select ${FINANCE_COLUMNS} from quotes x ${FINANCE_JOINS} where x.id = $1 and x.deleted_at is null`,
      [quoteId],
    );
    return row ?? null;
  }

  /** Live quotes, newest first, optionally of one project or by whether a correction is pending. */
  async listQuotes({ projectId = null, correction = null, limit = 50, offset = 0 } = {}) {
    return this.#rows(
      `select ${FINANCE_COLUMNS} from quotes x ${FINANCE_JOINS}
        where x.deleted_at is null
          and ($1::bigint is null or x.project_id = $1::bigint)
          and ($2::boolean is null or (x.correction_requested_at is not null) = $2::boolean)
        order by x.created_at desc, x.id desc
        limit $3 offset $4`,
      [projectId, correction, limit, offset],
    );
  }

  async createInvoice(fields, actorId) {
    return this.#financeInsert("invoices", fields, { action: "invoice_created", actorId });
  }

  async updateInvoice(invoiceId, fields, { action = "invoice_updated", actorId, guard }) {
    return this.#financeUpdate("invoices", invoiceId, fields, { action, actorId, guard });
  }

  async getInvoice(invoiceId) {
    const [row] = await this.#rows(
      `select ${INVOICE_COLUMNS} from invoices x ${INVOICE_JOINS} where x.id = $1 and x.deleted_at is null`,
      [invoiceId],
    );
    return row ?? null;
  }

  /** Live invoices, newest first, optionally of one project or by whether a correction is pending. */
  async listInvoices({ projectId = null, correction = null, limit = 50, offset = 0 } = {}) {
    return this.#rows(
      `select ${INVOICE_COLUMNS} from invoices x ${INVOICE_JOINS}
        where x.deleted_at is null
          and ($1::bigint is null or x.project_id = $1::bigint)
          and ($2::boolean is null or (x.correction_requested_at is not null) = $2::boolean)
        order by x.created_at desc, x.id desc
        limit $3 offset $4`,
      [projectId, correction, limit, offset],
    );
  }

  /** Whether `fileId` is a live file somewhere under the project's folder. */
  async isProjectFile(projectId, fileId) {
    const [row] = await this.#rows(
      `with recursive tree as (
         select p.folder_id as id, 0 as depth
           from projects p where p.id = $1 and p.folder_id is not null
         union all
         select f.id, t.depth + 1
           from folders f join tree t on f.parent_id = t.id
          where t.depth < 100 and f.deleted_at is null
       )
       select exists (
         select 1 from files fi
          where fi.id = $2 and fi.deleted_at is null and fi.folder_id in (select id from tree)
       ) as within`,
      [projectId, fileId],
    );
    return row.within;
  }

  /** Stamps or clears a project's `finance_completed_*` columns, logged as `action`. */
  async setFinanceComplete(projectId, fields, { action, actorId }) {
    return this.#financeUpdate("projects", projectId, fields, { action, actorId });
  }

  async setExpectedInvoices(projectId, count) {
    const [row] = await this.#rows(
      `update projects set expected_invoice_count = $2::int
        where id = $1 and deleted_at is null
        returning *`,
      [projectId, count],
    );
    return row ?? null;
  }

  /**
   * Live projects with their finance standing, the ones missing the most invoices first. `flags`
   * are what finance should look at (DATAMODEL §2.20): fewer invoices than expected, costed with
   * no standing quote, delivered or closed costed work with no invoice, and nothing recorded at
   * all. One statement. A `no_finance` project is left out of the list, and alone shows no flags.
   * Without `projectId`, `completed` picks the projects finance marked complete or the open ones.
   *
   * @param {{projectId?: number|null, flag?: string|null, completed?: boolean, limit?: number, offset?: number}} filter
   */
  async financeProjects({ projectId = null, flag = null, completed = false, limit = 50, offset = 0 } = {}) {
    return this.#rows(
      `with ${financeStanding(`p.id = $1::bigint or ($1::bigint is null and not p.no_finance
                                and (p.finance_completed_at is not null) = $5::boolean)`)}
       select * from flagged
        where $2::text is null or $2::text = any(flags)
        order by missing desc, cardinality(flags) desc, id desc
        limit $3 offset $4`,
      [projectId, flag, limit, offset, completed],
    );
  }

  /**
   * The finance digest, in one statement, at most once per person every `days` days. Counts the projects that are not archived and
   * show a gap -- any flag but `no_finance_records`, which alone is normal for work without cost
   * and is already `costed_no_quote` for work with it. Every holder of `finance.read` gets the
   * count per flag; every lead of an area with a stage in such a project gets their projects' keys
   * (the first ten). The key is the person and the first day of the `days`-day window holding
   * today in Querétaro time (windows counted from 2000-01-01), so a rerun inside it writes nothing.
   *
   * @param {string} now ISO timestamp
   * @param {number} days
   * @returns {Promise<object[]>} the notifications written
   */
  async notifyFinanceGaps(now, days) {
    return this.#rows(
      `with today as (
         select ($1::timestamptz at time zone 'America/Mexico_City')::date as d
       ),
       window_start as (
         select to_char(date '2000-01-01' + ((d - date '2000-01-01') / $2::int) * $2::int, 'YYYY-MM-DD') as w
           from today
       ),
       ${financeStanding("p.archived_at is null")},
       gaps as (
         select id, key, flags from flagged
          where cardinality(array_remove(flags, 'no_finance_records')) > 0
       ),
       totals as (
         select count(*)::int as projects,
                count(*) filter (where 'missing_invoices' = any(flags))::int as missing,
                count(*) filter (where 'costed_no_quote' = any(flags))::int as no_quote,
                count(*) filter (where 'delivered_no_invoice' = any(flags))::int as no_invoice,
                count(*) filter (where 'invoice_not_in_oficio' = any(flags))::int as unsent,
                count(*) filter (where 'payment_no_folio' = any(flags))::int as no_folio,
                count(*) filter (where 'correction_requested' = any(flags))::int as corrections
           from gaps
       ),
       finance_people as (
         select distinct u.id
           from users u
           join role_permissions rp on rp.role_id = u.role_id
           join permissions pm on pm.id = rp.permission_id and pm.code = 'finance.read'
          where u.deleted_at is null
       ),
       lead_projects as (
         select am.user_id, g.key
           from gaps g
           join flow_phases fp on fp.project_id = g.id
           join flow_stages fs on fs.phase_id = fp.id
           join area_members am on am.area_id = fs.area_id and am.is_area_leader
           join users u on u.id = am.user_id and u.deleted_at is null
          group by am.user_id, g.key
       ),
       per_lead as (
         select user_id, count(*)::int as projects,
                array_to_string((array_agg(key order by key))[1:10], ', ') as keys
           from lead_projects
          group by user_id
       ),
       messages as (
         select f.id as user_id, 'finance' as audience,
                t.projects || ' proyecto(s) con pendientes de finanzas: '
                  || t.missing || ' con facturas faltantes, '
                  || t.no_quote || ' con costo y sin cotización, '
                  || t.no_invoice || ' entregados sin facturas, '
                  || t.unsent || ' con facturas sin oficio, '
                  || t.no_folio || ' con pagos sin folio de rastreo y '
                  || t.corrections || ' con correcciones pendientes.' as message
           from finance_people f, totals t
          where t.projects > 0
         union all
         select l.user_id, 'lead',
                'Proyectos de tu área con pendientes de finanzas: ' || l.keys
                  || case when l.projects > 10 then ' y ' || (l.projects - 10) || ' más' else '' end
                  || '. Sube sus cotizaciones y facturas.'
           from per_lead l
       )
       insert into notifications (
         user_id, category, type, title, message, source_type, source_id, dedup_key
       )
       select m.user_id, 'recordatorio', 'proyecto', 'Pendientes de finanzas', m.message,
              null, null, 'finance-gaps:' || m.audience || ':' || window_start.w
         from messages m, window_start
       on conflict (user_id, dedup_key) where dedup_key is not null do nothing
       returning *`,
      [now, days],
    );
  }

  async getOficio(oficioId) {
    const [row] = await this.#rows(`${OFICIO_SELECT} where o.id = $1 and o.deleted_at is null`, [oficioId]);
    return row ?? null;
  }

  /** Live oficios, newest first, optionally of one project or by whether a correction is pending. */
  async listOficios({ projectId = null, correction = null, limit = 50, offset = 0 } = {}) {
    return this.#rows(
      `${OFICIO_SELECT}
        where o.deleted_at is null
          and ($1::bigint is null or o.project_id = $1::bigint)
          and ($2::boolean is null or (o.correction_requested_at is not null) = $2::boolean)
        order by o.created_at desc, o.id desc
        limit $3 offset $4`,
      [projectId, correction, limit, offset],
    );
  }

  /**
   * Creates an oficio and puts `invoiceIds` in it, logging both, in one statement. Only live
   * invoices of the same project that are in no oficio are taken; the caller checks them first.
   *
   * @returns {Promise<object>} the new oficio row
   */
  async createOficio(fields, invoiceIds, actorId) {
    const columns = Object.keys(fields);
    const [row] = await this.#rows(
      `with changed as (
         insert into oficios (${columns.join(", ")})
         select ${columns.join(", ")} from json_populate_record(null::oficios, $2::json)
         returning *
       ),
       attached as (
         update invoices i set oficio_id = (select id from changed)
          where i.id = any(coalesce($3::bigint[], '{}')) and i.deleted_at is null and i.oficio_id is null
            and i.project_id = (select project_id from changed)
         returning i.*
       ),
       ${loggedChange("oficio_created", "oficios", "$1")},
       ${loggedChange("invoice_updated", "invoices", "$1", beforeRow("invoices"), { source: "attached", name: "logged_attached" })}
       select * from changed`,
      [actorId, JSON.stringify(fields), this.#idArray(invoiceIds)],
    );
    return row;
  }

  async updateOficio(oficioId, fields, { actorId, guard }) {
    return this.#financeUpdate("oficios", oficioId, fields, { action: "oficio_updated", actorId, guard });
  }

  /**
   * Replaces the invoices of an oficio, logging each invoice that leaves or joins, in one statement.
   *
   * @returns {Promise<boolean>} false when the oficio is missing
   */
  async setOficioInvoices(oficioId, invoiceIds, actorId) {
    const [row] = await this.#rows(
      `with prior as (
         select * from oficios x where x.id = $2 and x.deleted_at is null
       ),
       detached as (
         update invoices i set oficio_id = null
           from prior
          where i.oficio_id = prior.id and not (i.id = any(coalesce($3::bigint[], '{}')))
         returning i.*
       ),
       attached as (
         update invoices i set oficio_id = prior.id
           from prior
          where i.id = any(coalesce($3::bigint[], '{}')) and i.oficio_id is null and i.deleted_at is null
            and i.project_id = prior.project_id
         returning i.*
       ),
       ${loggedChange("invoice_updated", "invoices", "$1", beforeRow("invoices"), { source: "detached", name: "logged_detached" })},
       ${loggedChange("invoice_updated", "invoices", "$1", beforeRow("invoices"), { source: "attached", name: "logged_attached" })}
       select exists (select 1 from prior) as found`,
      [actorId, oficioId, this.#idArray(invoiceIds)],
    );
    return row.found;
  }

  /**
   * Deletes an oficio and releases its invoices, logged, in one statement.
   *
   * @returns {Promise<object | null>} the deleted row, or null when missing
   */
  async deleteOficio(oficioId, actorId, at) {
    const [row] = await this.#rows(
      `with prior as (
         select * from oficios x where x.id = $2 and x.deleted_at is null
       ),
       changed as (
         update oficios x set deleted_at = $3::timestamptz from prior where x.id = prior.id returning x.*
       ),
       released as (
         update invoices i set oficio_id = null from prior where i.oficio_id = prior.id returning i.*
       ),
       ${loggedChange("oficio_deleted", "oficios", "$1", "(select to_jsonb(prior) from prior)")},
       ${loggedChange("invoice_updated", "invoices", "$1", beforeRow("invoices"), { source: "released", name: "logged_released" })}
       select * from changed`,
      [actorId, oficioId, at],
    );
    return row ?? null;
  }

  async createPayment(fields, actorId) {
    return this.#financeInsert("payments", fields, { action: "payment_created", actorId });
  }

  async updatePayment(paymentId, fields, { action = "payment_updated", actorId }) {
    return this.#financeUpdate("payments", paymentId, fields, { action, actorId });
  }

  async getPayment(paymentId) {
    const [row] = await this.#rows(`${PAYMENT_SELECT} where x.id = $1 and x.deleted_at is null`, [paymentId]);
    return row ?? null;
  }

  /** Live payments, newest first; `missingFolio` keeps those with no tracking folio (RF-FIN-14). */
  async listPayments({ projectId = null, direction = null, missingFolio = null, limit = 50, offset = 0 } = {}) {
    return this.#rows(
      `${PAYMENT_SELECT}
        where x.deleted_at is null
          and ($1::bigint is null or x.project_id = $1::bigint)
          and ($2::text is null or x.direction = $2::text)
          and ($3::boolean is null or (x.tracking_folio is null) = $3::boolean)
        order by x.paid_on desc nulls last, x.id desc
        limit $4 offset $5`,
      [projectId, direction, missingFolio, limit, offset],
    );
  }

  async createReceipt(fields, actorId) {
    return this.#financeInsert("receipts", fields, { action: "receipt_created", actorId });
  }

  async updateReceipt(receiptId, fields, { action = "receipt_updated", actorId, guard }) {
    return this.#financeUpdate("receipts", receiptId, fields, { action, actorId, guard });
  }

  async getReceipt(receiptId) {
    const [row] = await this.#rows(`${RECEIPT_SELECT} where x.id = $1 and x.deleted_at is null`, [receiptId]);
    return row ?? null;
  }

  /** Live referenced receipts, newest first, optionally of one project or by whether a correction is pending. */
  async listReceipts({ projectId = null, correction = null, limit = 50, offset = 0 } = {}) {
    return this.#rows(
      `${RECEIPT_SELECT}
        where x.deleted_at is null
          and ($1::bigint is null or x.project_id = $1::bigint)
          and ($2::boolean is null or (x.correction_requested_at is not null) = $2::boolean)
        order by x.created_at desc, x.id desc
        limit $3 offset $4`,
      [projectId, correction, limit, offset],
    );
  }

  /** Active absence types, or all when `activeOnly` is false. */
  async listAbsenceTypes(activeOnly = true) {
    return this.#rows(
      `select * from absence_types
        where $1::boolean is false or is_active = true
        order by label`,
      [activeOnly],
    );
  }

  async getAbsenceType(id) {
    const [row] = await this.#rows(
      `select * from absence_types where id = $1`,
      [id],
    );
    return row ?? null;
  }

  async createAbsenceType({ code, label, unit, consumes_balance, requires_document }) {
    const [row] = await this.#rows(
      `insert into absence_types (code, label, unit, consumes_balance, requires_document)
       values ($1, $2, $3, $4, $5)
       returning *`,
      [code, label, unit, consumes_balance, requires_document],
    );
    return row;
  }

  async updateAbsenceType(id, fields) {
    const columns = Object.keys(fields);
    if (columns.length === 0) return this.getAbsenceType(id);
    const sets = columns.map((col, i) => `${col} = $${i + 2}`);
    const [row] = await this.#rows(
      `update absence_types set ${sets.join(", ")} where id = $1 returning *`,
      [id, ...Object.values(fields)],
    );
    return row ?? null;
  }

  /** Entitlements for one contract type, with the absence type's code and label. */
  async listEntitlements(contractTypeId) {
    return this.#rows(
      `select cte.*, at.code as type_code, at.label as type_label
         from contract_type_entitlements cte
         join absence_types at on at.id = cte.absence_type_id
        where cte.contract_type_id = $1
        order by at.label, cte.valid_from desc`,
      [contractTypeId],
    );
  }

  /** The entitlement in force on `onDate` for a (contract type, absence type) pair, or null. */
  async getEffectiveEntitlement(contractTypeId, absenceTypeId, onDate) {
    const [row] = await this.#rows(
      `select cte.*, at.code as type_code, at.label as type_label
         from contract_type_entitlements cte
         join absence_types at on at.id = cte.absence_type_id
        where cte.contract_type_id = $1
          and cte.absence_type_id = $2
          and cte.valid_from <= $3::date
          and (cte.valid_to is null or cte.valid_to >= $3::date)`,
      [contractTypeId, absenceTypeId, onDate],
    );
    return row ?? null;
  }

  /** Removes an entitlement that is being replaced on the same start date. */
  async deleteEntitlement(id) {
    await this.#rows(`delete from contract_type_entitlements where id = $1`, [id]);
  }

  /** Closes an open entitlement by setting its valid_to; null when already closed or missing. */
  async closeEntitlement(id, validTo) {
    const [row] = await this.#rows(
      `update contract_type_entitlements set valid_to = $2::date
        where id = $1 and valid_to is null
       returning *`,
      [id, validTo],
    );
    return row ?? null;
  }

  async createEntitlement({ contract_type_id, absence_type_id, amount, valid_from, valid_to }) {
    const [row] = await this.#rows(
      `insert into contract_type_entitlements
              (contract_type_id, absence_type_id, amount, valid_from, valid_to)
       values ($1, $2, $3::numeric, $4::date, $5::date)
       returning *`,
      [contract_type_id, absence_type_id, amount, valid_from, valid_to],
    );
    return row;
  }

  async updateEntitlement(id, fields) {
    const columns = Object.keys(fields);
    if (columns.length === 0) return null;
    const sets = columns.map((col, i) => `${col} = $${i + 2}`);
    const [row] = await this.#rows(
      `update contract_type_entitlements set ${sets.join(", ")} where id = $1 returning *`,
      [id, ...Object.values(fields)],
    );
    return row ?? null;
  }

  async getBalance(userId, absenceTypeId, cycleStart) {
    const [row] = await this.#rows(
      `select lb.*, at.code as type_code, at.label as type_label
         from leave_balances lb
         join absence_types at on at.id = lb.absence_type_id
        where lb.user_id = $1 and lb.absence_type_id = $2 and lb.cycle_start = $3::date`,
      [userId, absenceTypeId, cycleStart],
    );
    return row ?? null;
  }

  async listBalances(userId) {
    return this.#rows(
      `select lb.*, at.code as type_code, at.label as type_label, at.consumes_balance
         from leave_balances lb
         join absence_types at on at.id = lb.absence_type_id
        where lb.user_id = $1
        order by lb.cycle_start desc, at.label`,
      [userId],
    );
  }

  /**
   * Creates the balances a person is due in a cycle and has no row for: a copy of their contract
   * type's cap valid on `on` (RF-AUS-04), with what the absences already authorised in that cycle
   * consumed. With `absenceTypeId`, only that type's.
   */
  async ensureBalances(userId, { cycleStart, cycleEnd, on, absenceTypeId = null }) {
    await this.#rows(
      `insert into leave_balances (user_id, absence_type_id, cycle_start, cycle_end, granted, used)
       select u.id, t.id, $2::date, $3::date, c.amount,
              ${CONSUMED_IN_CYCLE}
         from users u
         join contract_type_entitlements c on c.contract_type_id = u.contract_type_id
         join absence_types t on t.id = c.absence_type_id and t.consumes_balance
        where u.id = $1::bigint
          and c.valid_from <= $4::date and (c.valid_to is null or c.valid_to >= $4::date)
          and ($5::bigint is null or t.id = $5::bigint)
       on conflict (user_id, absence_type_id, cycle_start) do nothing`,
      [userId, cycleStart, cycleEnd, on, absenceTypeId],
    );
  }

  /** Grants a person their own amount (RF-AUS-05). Null when either id is unknown or the type has no balance. */
  async upsertBalance(userId, absenceTypeId, { cycleStart, cycleEnd, granted, note }) {
    const [row] = await this.#rows(
      `insert into leave_balances (user_id, absence_type_id, cycle_start, cycle_end, granted, used, note)
       select u.id, t.id, $2::date, $3::date, $4::numeric, ${CONSUMED_IN_CYCLE}, $5::text
         from users u, absence_types t
        where u.id = $1::bigint and t.id = $6::bigint and t.consumes_balance
       on conflict (user_id, absence_type_id, cycle_start)
       do update set granted = excluded.granted, note = excluded.note
       returning *`,
      [userId, cycleStart, cycleEnd, granted, note, absenceTypeId],
    );
    return row ?? null;
  }

  /**
   * Creates the event, the absence row, the participant and the first history entry in one
   * statement. Returns the joined result, or null when the event type does not exist.
   */
  async createAbsence({ title, description, allDay, startsAt, endsAt, rule, recurrenceUntil,
                         createdBy, reason, absenceTypeId, documentFileId, userId, areaId }) {
    const [row] = await this.#rows(
      `with evt as (
         insert into events (event_type_id, title, description, all_day, starts_at, ends_at,
                             timezone, rule, recurrence_until, created_by)
         select id, $1, $2, $3, $4::timestamptz, $5::timestamptz, 'America/Mexico_City',
                $6, $7::timestamptz, $8::bigint
           from event_types where code = 'ausencia'
         returning *
       ),
       abs as (
         insert into absences (event_id, reason, absence_type_id, document_file_id)
         select evt.id, $9, $10::bigint, $11::bigint from evt
         returning *
       ),
       part as (
         insert into event_participants (event_id, user_id, area_id)
         select evt.id, $12::bigint, $13::bigint from evt
         returning *
       ),
       hist as (
         insert into absence_status_history (event_id, status, changed_by)
         select evt.id, 'requested', $8::bigint from evt
       )
       select abs.event_id, abs.reason, abs.status, abs.absence_type_id, abs.document_file_id,
              abs.created_at, evt.starts_at, evt.ends_at, evt.all_day, evt.title,
              evt.rule, evt.recurrence_until, part.user_id, part.area_id
         from abs
         join evt on evt.id = abs.event_id
         join part on part.event_id = evt.id`,
      [title, description, allDay, startsAt, endsAt, rule, recurrenceUntil,
       createdBy, reason, absenceTypeId, documentFileId, userId, areaId],
    );
    return row ?? null;
  }

  /**
   * Rewrites the type, reason and dates of an absence, only while it is requested. The status
   * check is in the statement so an approval that lands first wins. Returns false otherwise.
   */
  async updateRequestedAbsence(eventId, { absenceTypeId, startsAt, endsAt, reason, title }) {
    const [row] = await this.#rows(
      `with abs as (
         update absences
            set absence_type_id = $2::bigint, reason = $3::text
          where event_id = $1::bigint and status = 'requested'
         returning event_id
       )
       update events e
          set starts_at = $4::timestamptz, ends_at = $5::timestamptz,
              title = $6::text, description = $3::text
         from abs
        where e.id = abs.event_id
       returning e.id`,
      [eventId, absenceTypeId, reason, startsAt, endsAt, title],
    );
    return Boolean(row);
  }

  /** One absence with its event, participant, and type; null when missing. */
  async getAbsence(eventId) {
    const [row] = await this.#rows(
      `select a.event_id, a.reason, a.status, a.absence_type_id, a.document_file_id,
              a.approved_by, a.approved_at, a.created_at,
              at.code as type_code, at.label as type_label, at.consumes_balance,
              e.starts_at, e.ends_at, e.all_day, e.title, e.description,
              e.rule, e.recurrence_until,
              ep.user_id, ep.area_id, u.full_name as user_name,
              ar.name as area_name, approver.full_name as approved_by_name
         from absences a
         join events e on e.id = a.event_id
         join absence_types at on at.id = a.absence_type_id
         join event_participants ep on ep.event_id = a.event_id
         left join users u on u.id = ep.user_id
         left join areas ar on ar.id = ep.area_id
         left join users approver on approver.id = a.approved_by
        where a.event_id = $1`,
      [eventId],
    );
    return row ?? null;
  }

  /**
   * Absences, newest first. With `viewerId`, only that person's own and everyone's `approved` and
   * `taken` ones, which is what availability is (RF-AUS-12).
   */
  async listAbsences({ userId = null, areaId = null, status = null, absenceTypeId = null,
                        viewerId = null, limit = 50, offset = 0 } = {}) {
    return this.#rows(
      `select a.event_id, a.reason, a.status, a.absence_type_id, a.document_file_id,
              a.approved_by, a.approved_at, a.created_at,
              at.code as type_code, at.label as type_label, at.consumes_balance,
              e.starts_at, e.ends_at, e.all_day, e.title,
              ep.user_id, ep.area_id, u.full_name as user_name,
              ar.name as area_name
         from absences a
         join events e on e.id = a.event_id
         join absence_types at on at.id = a.absence_type_id
         join event_participants ep on ep.event_id = a.event_id
         left join users u on u.id = ep.user_id
         left join areas ar on ar.id = ep.area_id
        where ($1::bigint is null or ep.user_id = $1::bigint)
          and ($2::bigint is null or ep.area_id = $2::bigint)
          and ($3::text is null or a.status = $3::text)
          and ($4::bigint is null or a.absence_type_id = $4::bigint)
          and ($7::bigint is null or ep.user_id = $7::bigint or a.status in ('approved', 'taken'))
        order by a.created_at desc, a.event_id desc
        limit $5 offset $6`,
      [userId, areaId, status, absenceTypeId, limit, offset, viewerId],
    );
  }

  /**
   * Transitions an absence out of `from`, with its history row and its effect on the balance, in one
   * statement. Null when it was no longer in `from`, so two decisions at once cannot both count.
   */
  async updateAbsenceStatus(eventId, {
    from, status, changedBy, note = null, approvedBy = null, approvedAt = null,
    balanceDelta = 0, cycleStart = null,
  }) {
    const [row] = await this.#rows(
      `with changed as (
         update absences set status = $2,
           approved_by = coalesce($4::bigint, approved_by),
           approved_at = coalesce($5::timestamptz, approved_at)
         where event_id = $1 and status = $7
         returning *
       ),
       hist as (
         insert into absence_status_history (event_id, status, changed_by, note)
         select event_id, $2, $3::bigint, $6 from changed
       ),
       balance as (
         update leave_balances lb set used = greatest(0, lb.used + $8::numeric)
           from changed c
           join event_participants p on p.event_id = c.event_id
          where $8::numeric <> 0 and lb.user_id = p.user_id
            and lb.absence_type_id = c.absence_type_id and lb.cycle_start = $9::date
       )
       select changed.*, e.starts_at, e.ends_at, e.all_day,
              ep.user_id, ep.area_id
         from changed
         join events e on e.id = changed.event_id
         join event_participants ep on ep.event_id = changed.event_id`,
      [eventId, status, changedBy, approvedBy, approvedAt, note, from, balanceDelta, cycleStart],
    );
    return row ?? null;
  }

  /** The system folder for absence documents, by its key. */
  async getAbsenceDocumentFolder() {
    const [row] = await this.#rows(
      `select id from folders where system_key = 'absence_documents' and deleted_at is null`,
      [],
    );
    return row ?? null;
  }

  /**
   * Creates the system folder for absence documents, owned by the oldest admin account. A migration
   * cannot: a folder needs an owner, and a new database has no users. Safe to run twice at once.
   *
   * @returns {Promise<{id: number}|null>} Null when there is no admin.
   */
  async createAbsenceDocumentFolder() {
    const [row] = await this.#rows(
      `insert into folders (parent_id, name, owner_id, system_key)
       select null, 'Oficios de ausencia', u.id, 'absence_documents'
         from users u
         join roles r on r.id = u.role_id
        where r.name = 'admin' and u.deleted_at is null
        order by u.id
        limit 1
       on conflict (system_key) where system_key is not null do update set deleted_at = null
       returning id`,
      [],
    );
    return row ?? null;
  }

  /** Links a file to an absence as its backing document. */
  async setAbsenceDocument(eventId, fileId) {
    await this.#rows(
      `update absences set document_file_id = $2 where event_id = $1`,
      [eventId, fileId],
    );
  }

  async absenceStatusHistory(eventId) {
    return this.#rows(
      `select h.*, u.full_name as changed_by_name
         from absence_status_history h
         left join users u on u.id = h.changed_by
        where h.event_id = $1
        order by h.changed_at`,
      [eventId],
    );
  }

  async listPrintMachines() {
    return this.#rows("select * from print_machines order by name");
  }

  async createPrintMachine({ name }) {
    const [row] = await this.#rows(
      "insert into print_machines (name) values ($1) returning *",
      [name],
    );
    return row;
  }

  async updatePrintMachine(id, { name, isActive }) {
    const [row] = await this.#rows(
      `update print_machines
          set name = coalesce($2::varchar, name),
              is_active = coalesce($3::boolean, is_active)
        where id = $1 returning *`,
      [id, name ?? null, isActive ?? null],
    );
    return row;
  }

  async listPantones({ entity = null } = {}) {
    return this.#rows(
      `select * from pantone_catalog
        where ($1::text is null or lower(entity_name) like '%' || lower($1) || '%')
        order by entity_name, pantone_code`,
      [entity],
    );
  }

  async lookupPantones(entityName) {
    return this.#rows(
      `select * from pantone_catalog
        where lower(entity_name) = lower($1) and is_active
        order by pantone_code`,
      [entityName],
    );
  }

  async createPantone({ entityName, pantoneCode, hexValue }) {
    const [row] = await this.#rows(
      `insert into pantone_catalog (entity_name, pantone_code, hex_value)
       values ($1, $2, $3) returning *`,
      [entityName, pantoneCode, hexValue ?? null],
    );
    return row;
  }

  async updatePantone(id, { entityName, pantoneCode, hexValue, isActive }) {
    const [row] = await this.#rows(
      `update pantone_catalog
          set entity_name  = coalesce($2::varchar, entity_name),
              pantone_code = coalesce($3::varchar, pantone_code),
              hex_value    = coalesce($4::varchar, hex_value),
              is_active    = coalesce($5::boolean, is_active)
        where id = $1 returning *`,
      [id, entityName ?? null, pantoneCode ?? null, hexValue ?? null, isActive ?? null],
    );
    return row;
  }

  async deletePantone(id) {
    const [row] = await this.#rows(
      "delete from pantone_catalog where id = $1 returning *",
      [id],
    );
    return row;
  }

  async nextPrintOrderNumber(year) {
    const [{ max: last }] = await this.#rows(
      `select max(order_number) as max from print_orders
        where order_number like $1`,
      [`OT-${year}-%`],
    );
    if (!last) return `OT-${year}-0001`;
    const seq = parseInt(last.split("-")[2], 10) + 1;
    return `OT-${year}-${String(seq).padStart(4, "0")}`;
  }

  async listPrintOrders({ status = null, projectId = null } = {}) {
    return this.#rows(
      `select po.*, p.key as project_key, p.title as project_title,
              p.requester as project_requester, p.priority as project_priority, pm.name as machine_name
         from print_orders po
         join projects p on p.id = po.project_id
         join print_machines pm on pm.id = po.machine_id
        where ($1::text is null or po.status = $1)
          and ($2::bigint is null or po.project_id = $2)
        -- The most urgent project first, never by arrival (RF-FLW-08); between equals, the oldest.
        order by p.priority desc, po.created_at, po.id`,
      [status, projectId],
    );
  }

  async getPrintOrder(id) {
    const [row] = await this.#rows(
      `select po.*, p.key as project_key, p.title as project_title,
              p.requester as project_requester, p.priority as project_priority, pm.name as machine_name
         from print_orders po
         join projects p on p.id = po.project_id
         join print_machines pm on pm.id = po.machine_id
        where po.id = $1`,
      [id],
    );
    return row;
  }

  async createPrintOrder(fields) {
    const [row] = await this.#rows(
      `insert into print_orders
         (project_id, order_number, machine_id, entity_name, pantone_code,
          pantalla, trabajo, papel_type, papel_size, cantidad, laminas,
          frente, vuelta, corte, folio, paquetes_d, pegado, copiante, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       returning *`,
      [
        fields.projectId, fields.orderNumber, fields.machineId,
        fields.entityName ?? null, fields.pantoneCode ?? null,
        fields.pantalla ?? null, fields.trabajo,
        fields.papelType ?? null, fields.papelSize ?? null,
        fields.cantidad ?? null, fields.laminas ?? null,
        fields.frente ?? false, fields.vuelta ?? false,
        fields.corte ?? null, fields.folio ?? null,
        fields.paquetes_d ?? null, fields.pegado ?? false, fields.copiante ?? false,
        fields.notes ?? null, fields.createdBy,
      ],
    );
    return row;
  }

  async updatePrintOrder(id, fields) {
    const [row] = await this.#rows(
      `update print_orders set
         machine_id   = coalesce($2::bigint, machine_id),
         entity_name  = coalesce($3::varchar, entity_name),
         pantone_code = coalesce($4::varchar, pantone_code),
         pantalla     = coalesce($5::varchar, pantalla),
         trabajo      = coalesce($6::varchar, trabajo),
         papel_type   = coalesce($7::varchar, papel_type),
         papel_size   = coalesce($8::varchar, papel_size),
         cantidad     = coalesce($9::int, cantidad),
         laminas      = coalesce($10::int, laminas),
         frente       = coalesce($11::boolean, frente),
         vuelta       = coalesce($12::boolean, vuelta),
         corte        = coalesce($13::varchar, corte),
         folio        = coalesce($14::varchar, folio),
         paquetes_d   = coalesce($15::int, paquetes_d),
         pegado       = coalesce($16::boolean, pegado),
         copiante     = coalesce($17::boolean, copiante),
         notes        = coalesce($18::text, notes),
         updated_at   = now()
       where id = $1 returning *`,
      [
        id, fields.machineId ?? null, fields.entityName ?? null,
        fields.pantoneCode ?? null, fields.pantalla ?? null,
        fields.trabajo ?? null, fields.papelType ?? null,
        fields.papelSize ?? null, fields.cantidad ?? null,
        fields.laminas ?? null, fields.frente ?? null,
        fields.vuelta ?? null, fields.corte ?? null,
        fields.folio ?? null, fields.paquetesD ?? null,
        fields.pegado ?? null, fields.copiante ?? null,
        fields.notes ?? null,
      ],
    );
    return row;
  }

  async updatePrintOrderStatus(id, { status, completedAt }) {
    const [row] = await this.#rows(
      `update print_orders
          set status = $2, completed_at = $3::timestamptz, updated_at = now()
        where id = $1 returning *`,
      [id, status, completedAt ?? null],
    );
    return row;
  }

  async deletePrintOrder(id) {
    const [row] = await this.#rows(
      "delete from print_orders where id = $1 returning *",
      [id],
    );
    return row;
  }

  async listVehicles() {
    return this.#rows("select * from vehicles order by name");
  }

  async getVehicle(id) {
    const [row] = await this.#rows("select * from vehicles where id = $1", [id]);
    return row ?? null;
  }

  async createVehicle({ name, plate }) {
    const [row] = await this.#rows(
      "insert into vehicles (name, plate) values ($1, $2) returning *",
      [name, plate],
    );
    return row;
  }

  /** A null field keeps its value. */
  async updateVehicle(id, { name, plate, isActive }) {
    const [row] = await this.#rows(
      `update vehicles
          set name = coalesce($2::varchar, name), plate = coalesce($3::varchar, plate),
              is_active = coalesce($4::boolean, is_active)
        where id = $1 returning *`,
      [id, name, plate, isActive],
    );
    return row ?? null;
  }

  /** The bookings that touch [from, to), or every one when both are null, earliest first. */
  async listVehicleBookings({ from = null, to = null, vehicleId = null } = {}) {
    return this.#rows(
      `select ${VEHICLE_BOOKING_COLUMNS} from ${VEHICLE_BOOKING_FROM}
        where ($1::timestamptz is null or vb.ends_at > $1::timestamptz)
          and ($2::timestamptz is null or vb.starts_at < $2::timestamptz)
          and ($3::bigint is null or vb.vehicle_id = $3::bigint)
        order by vb.starts_at, vb.id`,
      [from, to, vehicleId],
    );
  }

  async getVehicleBooking(id) {
    const [row] = await this.#rows(
      `select ${VEHICLE_BOOKING_COLUMNS} from ${VEHICLE_BOOKING_FROM} where vb.id = $1`,
      [id],
    );
    return row ?? null;
  }

  async insertVehicleBooking({ vehicleId, kind, destination, projectId, notes, startsAt, endsAt, bookedBy }) {
    const [row] = await this.#rows(
      `insert into vehicle_bookings (vehicle_id, kind, destination, project_id, notes, starts_at, ends_at, booked_by)
       values ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8)
       returning id`,
      [vehicleId, kind, destination, projectId, notes, startsAt, endsAt, bookedBy],
    );
    return this.getVehicleBooking(row.id);
  }

  /** A null field keeps its value. `clear` names `projectId` or `notes` to set them to null. */
  async updateVehicleBooking(id, { vehicleId, kind, destination, projectId, notes, startsAt, endsAt, clear = [] }) {
    const rows = await this.#rows(
      `update vehicle_bookings
          set vehicle_id = coalesce($2::bigint, vehicle_id), kind = coalesce($3, kind),
              destination = coalesce($4, destination),
              project_id = case when 'projectId' = any($9::text[]) then null else coalesce($5::bigint, project_id) end,
              notes = case when 'notes' = any($9::text[]) then null else coalesce($6, notes) end,
              starts_at = coalesce($7::timestamptz, starts_at), ends_at = coalesce($8::timestamptz, ends_at)
        where id = $1 returning id`,
      [id, vehicleId, kind, destination, projectId, notes, startsAt, endsAt, clear],
    );
    return rows.length > 0 ? this.getVehicleBooking(id) : null;
  }

  async deleteVehicleBooking(id) {
    const rows = await this.#rows("delete from vehicle_bookings where id = $1 returning id", [id]);
    return rows.length > 0;
  }

  /** Who is away on each day in [from, to], from the availability view only (RF-AUS-10, RF-AUS-12). */
  async listAvailability({ from, to, areaId = null, userId = null }) {
    return this.#rows(
      `select d::date as day, av.user_id, u.full_name as user_name,
              av.area_id, a.name as area_name
         from generate_series($1::date, $2::date, interval '1 day') d
         join absence_availability av
           on (d::timestamp at time zone 'America/Mexico_City') < av.ends_at
          and ((d + interval '1 day')::timestamp at time zone 'America/Mexico_City') > av.starts_at
         left join users u on u.id = av.user_id
         left join areas a on a.id = av.area_id
        where ($3::bigint is null or av.area_id = $3::bigint)
          and ($4::bigint is null or av.user_id = $4::bigint)
        order by d, a.name, u.full_name`,
      [from, to, areaId, userId],
    );
  }

  async getPhotoRetention() {
    const [row] = await this.#rows("select * from photo_retention");
    return row;
  }

  async setPhotoRetention(days, userId) {
    const [row] = await this.#rows(
      `update photo_retention set days = $1, updated_by = $2, updated_at = now() returning *`,
      [days, userId],
    );
    return row;
  }

  async listPhotoPackages() {
    return this.#rows("select * from photo_packages order by is_active desc, price, name");
  }

  async getPhotoPackage(id) {
    const [row] = await this.#rows("select * from photo_packages where id = $1", [id]);
    return row ?? null;
  }

  async createPhotoPackage({ name, description, digitalCount, printCount, price, presalePrice }) {
    const [row] = await this.#rows(
      `insert into photo_packages (name, description, digital_count, print_count, price, presale_price)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [name, description, digitalCount, printCount, price, presalePrice],
    );
    return row;
  }

  /** A null field keeps its value. `clear` names `description` or `presalePrice` to set them to null. */
  async updatePhotoPackage(id, { name, description, digitalCount, printCount, price, presalePrice, isActive, clear = [] }) {
    const [row] = await this.#rows(
      `update photo_packages
          set name = coalesce($2::varchar, name),
              description = case when 'description' = any($9::text[]) then null else coalesce($3::text, description) end,
              digital_count = coalesce($4::integer, digital_count),
              print_count = coalesce($5::integer, print_count),
              price = coalesce($6::numeric, price),
              presale_price = case when 'presalePrice' = any($9::text[]) then null else coalesce($7::numeric, presale_price) end,
              is_active = coalesce($8::boolean, is_active)
        where id = $1 returning *`,
      [id, name, description, digitalCount, printCount, price, presalePrice, isActive, clear],
    );
    return row ?? null;
  }

  /** Every group, newest event first, with its folio count per status and its active packages. */
  async listPhotoGroups() {
    return this.#rows(
      `select g.*,
              (select count(*) from photo_folios f where f.group_id = g.id)::int as size,
              (select coalesce(json_object_agg(s.status, s.n), '{}'::json)
                 from (select status, count(*)::int as n from photo_folios f
                        where f.group_id = g.id group by status) s) as by_status,
              (select count(*) from photo_group_packages gp join photo_packages pk on pk.id = gp.package_id
                where gp.group_id = g.id and pk.is_active)::int as active_packages
         from photo_groups g
        order by g.event_starts_at desc, g.id desc`,
    );
  }

  /** The group with its size and the ids of the packages it offers. */
  async getPhotoGroup(id) {
    const [row] = await this.#rows(
      `select g.*,
              (select count(*) from photo_folios f where f.group_id = g.id)::int as size,
              coalesce((select array_agg(gp.package_id order by gp.package_id)
                          from photo_group_packages gp where gp.group_id = g.id), '{}') as package_ids
         from photo_groups g where g.id = $1`,
      [id],
    );
    return row ?? null;
  }

  /**
   * Creates the group, its offered packages (every active one when `packageIds` is null) and one
   * folio per hash, numbered 1..n in the order given. `downloadDays` null takes photo_retention's.
   */
  async createPhotoGroup({ name, code, startsAt, endsAt, presaleUntil, downloadDays, notes, createdBy, packageIds, hashes, sealed }) {
    const [row] = await this.#rows(
      `with g as (
         insert into photo_groups (name, code, event_starts_at, event_ends_at, presale_until,
                                   download_days, notes, created_by)
         values ($1, $2, $3, $4, $5::timestamptz,
                 coalesce($6::integer, (select days from photo_retention)), $7, $8)
         returning id
       ), p as (
         insert into photo_group_packages (group_id, package_id)
         select g.id, pk.id from g, photo_packages pk
          where case when $9::bigint[] is null then pk.is_active else pk.id = any($9::bigint[]) end
       ), f as (
         insert into photo_folios (group_id, number, code_hash, code_enc)
         select g.id, c.n, c.hash, c.enc
           from g, unnest($10::text[], $11::bytea[]) with ordinality as c(hash, enc, n)
       )
       select id from g`,
      [name, code, startsAt, endsAt, presaleUntil, downloadDays, notes, createdBy, packageIds, hashes, sealed],
    );
    return this.getPhotoGroup(row.id);
  }

  /**
   * A null field keeps its value. `clear` names `presaleUntil` or `notes`. A new `downloadDays`
   * moves `expires_at` of every folio whose photos are ready and not yet deleted.
   * `packageIds` non-null replaces what the group offers.
   */
  async updatePhotoGroup(id, { name, startsAt, endsAt, presaleUntil, downloadDays, notes, closed, packageIds, clear = [] }) {
    const rows = await this.#rows(
      `with g as (
         update photo_groups
            set name = coalesce($2::varchar, name),
                event_starts_at = coalesce($3::timestamptz, event_starts_at),
                event_ends_at = coalesce($4::timestamptz, event_ends_at),
                presale_until = case when 'presaleUntil' = any($10::text[]) then null
                                     else coalesce($5::timestamptz, presale_until) end,
                download_days = coalesce($6::integer, download_days),
                notes = case when 'notes' = any($10::text[]) then null else coalesce($7::text, notes) end,
                closed_at = case when $8::boolean is null then closed_at
                                 when $8::boolean then coalesce(closed_at, now()) else null end
          where id = $1
          returning id, download_days
       ), e as (
         update photo_folios f
            set expires_at = f.ready_at + make_interval(days => g.download_days)
           from g
          where $6::integer is not null and f.group_id = g.id
            and f.ready_at is not null and f.files_expired_at is null
       ), d as (
         delete from photo_group_packages
          where $9::bigint[] is not null and group_id in (select id from g)
            and package_id <> all($9::bigint[])
       ), p as (
         insert into photo_group_packages (group_id, package_id)
         select g.id, unnest($9::bigint[]) from g where $9::bigint[] is not null
         on conflict do nothing
       )
       select id from g`,
      [id, name, startsAt, endsAt, presaleUntil, downloadDays, notes, closed, packageIds, clear],
    );
    return rows.length > 0 ? this.getPhotoGroup(id) : null;
  }

  /** Appends one folio per hash after the group's highest number. */
  async addPhotoFolios(groupId, hashes, sealed) {
    return this.#rows(
      `insert into photo_folios (group_id, number, code_hash, code_enc)
       select $1, (select coalesce(max(number), 0) from photo_folios where group_id = $1) + c.n, c.hash, c.enc
         from unnest($2::text[], $3::bytea[]) with ordinality as c(hash, enc, n)
       returning id`,
      [groupId, hashes, sealed],
    );
  }

  /** The group's folios in number order, with the group code and how many live photos each has. */
  async listPhotoFolios(groupId) {
    return this.#rows(
      `select f.*, g.code as group_code, g.name as group_name,
              (select count(*) from photo_files pf where pf.folio_id = f.id and pf.kind = 'proof' and pf.deleted_at is null)::int as proof_count,
              (select count(*) from photo_files pf where pf.folio_id = f.id and pf.kind = 'final' and pf.deleted_at is null)::int as final_count
         from photo_folios f join photo_groups g on g.id = f.group_id
        where f.group_id = $1
        order by f.number`,
      [groupId],
    );
  }

  /** A folio with what the portal and the desk need of its group. Looked up by id or by code hash. */
  async getPhotoFolio({ id = null, hash = null }) {
    const [row] = await this.#rows(
      `select f.*, g.code as group_code, g.name as group_name, g.event_starts_at, g.event_ends_at,
              g.presale_until, g.download_days, g.closed_at as group_closed_at
         from photo_folios f join photo_groups g on g.id = f.group_id
        where ($1::bigint is not null and f.id = $1::bigint) or ($2::text is not null and f.code_hash = $2::text)`,
      [id, hash],
    );
    return row ?? null;
  }

  /** The packages group `groupId` offers, active or not, cheapest first. */
  async listGroupPhotoPackages(groupId) {
    return this.#rows(
      `select pk.* from photo_packages pk
         join photo_group_packages gp on gp.package_id = pk.id
        where gp.group_id = $1
        order by pk.price, pk.name`,
      [groupId],
    );
  }

  /** Sets the given folio columns. It throws on a key outside PHOTO_FOLIO_COLUMNS. */
  async updatePhotoFolio(id, fields) {
    const keys = Object.keys(fields);
    for (const key of keys) {
      if (!PHOTO_FOLIO_COLUMNS.includes(key)) throw new Error(`Not a writable folio column: ${key}`);
    }
    if (keys.length === 0) return this.getPhotoFolio({ id });
    const sets = keys.map((key, i) => `${key} = $${i + 2}`).join(", ");
    const rows = await this.#rows(
      `update photo_folios set ${sets} where id = $1 returning id`,
      [id, ...keys.map((key) => fields[key])],
    );
    return rows.length > 0 ? this.getPhotoFolio({ id }) : null;
  }

  async insertPhotoFile({ folioId, kind, hash, previewHash, name, size, mime, uploadedBy }) {
    const [row] = await this.#rows(
      `insert into photo_files (folio_id, kind, hash, preview_hash, name, size, mime, uploaded_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [folioId, kind, hash, previewHash, name, size, mime, uploadedBy],
    );
    return row;
  }

  /** The folio's live photos, oldest first, each with its download count. */
  async listPhotoFiles(folioId) {
    return this.#rows(
      `select pf.*, (select count(*) from photo_downloads d where d.file_id = pf.id)::int as downloads
         from photo_files pf
        where pf.folio_id = $1 and pf.deleted_at is null
        order by pf.kind, pf.created_at, pf.id`,
      [folioId],
    );
  }

  async getPhotoFile(id) {
    const [row] = await this.#rows("select * from photo_files where id = $1 and deleted_at is null", [id]);
    return row ?? null;
  }

  /** Marks exactly `fileIds` among the folio's live proofs as selected. */
  async setPhotoSelection(folioId, fileIds) {
    await this.#rows(
      `update photo_files set selected = (id = any($2::bigint[]))
        where folio_id = $1 and kind = 'proof' and deleted_at is null`,
      [folioId, fileIds],
    );
  }

  /** Soft-deletes one photo. @returns {Promise<object|null>} the row as it was. */
  async deletePhotoFile(id) {
    const [row] = await this.#rows(
      `update photo_files set deleted_at = now() where id = $1 and deleted_at is null returning *`,
      [id],
    );
    return row ?? null;
  }

  /** Whether a live photo still points at `hash`, as original or as preview. */
  async photoHashInUse(hash) {
    const [row] = await this.#rows(
      `select exists (select 1 from photo_files
                       where (hash = $1 or preview_hash = $1) and deleted_at is null) as used`,
      [hash],
    );
    return row.used;
  }

  async insertPhotoDownload(fileId, ip) {
    await this.#rows("insert into photo_downloads (file_id, ip) values ($1, $2::inet)", [fileId, ip]);
  }

  /**
   * Marks every folio past `expires_at` as expired and soft-deletes its photos.
   *
   * @returns {Promise<Array<{folio_id: number, hash: string, preview_hash: string|null}>>} the photos.
   */
  async expirePhotoFolios(now) {
    return this.#rows(
      `with f as (
         update photo_folios set files_expired_at = $1::timestamptz
          where expires_at <= $1::timestamptz and files_expired_at is null
          returning id
       )
       update photo_files pf set deleted_at = $1::timestamptz
         from f where pf.folio_id = f.id and pf.deleted_at is null
       returning pf.folio_id, pf.hash, pf.preview_hash`,
      [now],
    );
  }
}

/** The photo_folios columns updatePhotoFolio() may set. */
const PHOTO_FOLIO_COLUMNS = [
  "status", "full_name", "email", "phone", "school_id", "registered_via", "registered_at",
  "package_id", "package_name", "digital_count", "print_count", "amount", "caja_folio",
  "paid_at", "paid_by", "selection_locked_at", "ready_at", "expires_at", "printed_at", "delivered_at",
];

export default new Query();
