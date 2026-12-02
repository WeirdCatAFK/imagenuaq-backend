// Private notes on staff: what someone with access to «Empleados» wants to remember about a person.
// Only the author reads them. Every query filters by author in SQL, and the audit records who wrote
// about whom, never the text (DATAMODEL.md §2.24).
import query from "../resources/query.js";
import events from "../../utils/events.js";
import { ApiError } from "../../utils/ApiError.js";
import { requireId, requireText } from "../../utils/validate.js";

const BODY_MAX = 5000;

class StaffNotes {
  /**
   * The author's notes about one person, newest first.
   *
   * @returns {Promise<Array<{ id: number, subjectId: number, body: string, createdAt: string, updatedAt: string }>>}
   * @throws {ApiError} 404 when the person does not exist.
   */
  async list(subjectId, author) {
    const id = await this.#subject(subjectId);
    return (await query.listStaffNotes(author.id, id)).map(shapeNote);
  }

  /**
   * How many notes the author keeps on each person, as { [userId]: count }.
   *
   * @returns {Promise<Record<number, number>>}
   */
  async counts(author) {
    const rows = await query.countStaffNotes(author.id);
    return Object.fromEntries(rows.map((row) => [row.subject_id, row.count]));
  }

  /**
   * Writes a note about a person.
   *
   * @throws {ApiError} 400 on an empty or long body, 404 when the person does not exist.
   */
  async create(subjectId, { body } = {}, author) {
    const id = await this.#subject(subjectId);
    const text = requireText(body, "body", BODY_MAX);
    const row = await query.createStaffNote(author.id, id, text);
    await events.emit({
      action: "record_created",
      target: { table: "staff_notes", id: row.id },
      after: { subject_id: id },
    });
    return shapeNote(row);
  }

  /**
   * Rewrites one of the author's notes. Another author's note reads as missing.
   *
   * @throws {ApiError} 400 on an empty or long body, 404 when the author has no such note.
   */
  async update(noteId, { body } = {}, author) {
    const id = requireId(noteId, "noteId");
    const text = requireText(body, "body", BODY_MAX);
    const row = await query.updateStaffNote(author.id, id, text);
    if (!row) throw ApiError.notFound("Note not found.");
    await events.emit({
      action: "record_updated",
      target: { table: "staff_notes", id: row.id },
      after: { subject_id: row.subject_id },
    });
    return shapeNote(row);
  }

  /**
   * Deletes one of the author's notes. Another author's note reads as missing.
   *
   * @throws {ApiError} 404 when the author has no such note.
   */
  async remove(noteId, author) {
    const id = requireId(noteId, "noteId");
    const row = await query.deleteStaffNote(author.id, id);
    if (!row) throw ApiError.notFound("Note not found.");
    await events.emit({
      action: "record_deleted",
      target: { table: "staff_notes", id: row.id },
      before: { subject_id: row.subject_id },
    });
  }

  /** The person's id, after checking they exist. */
  async #subject(subjectId) {
    const id = requireId(subjectId, "userId");
    if (!(await query.getUser(id))) throw ApiError.notFound("User not found.");
    return id;
  }
}

function shapeNote(row) {
  return {
    id: row.id,
    subjectId: row.subject_id,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export default new StaffNotes();
