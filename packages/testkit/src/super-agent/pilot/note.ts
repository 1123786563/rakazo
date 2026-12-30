type NoteRequest = { recordId: string; text: string };

const customer = "customer-1";

/** Whether the one note approval allowed for a round was already requested. */
let requested = false;

/**
 * Turns the attachment id in a share receipt into the single CRM_CREATE_NOTE approval request for
 * the synthetic customer, or null when no request may be made: the receipt carries no attachment,
 * the record is not customer-1, or the round already asked. The request only asks a person for
 * approval; the note is not written here.
 */
export function requestNote(artifactId: string, record: string): NoteRequest | null {
  if (typeof artifactId !== "string" || artifactId.trim() === "") return null;
  if (record !== customer || requested) return null;
  requested = true;
  return { recordId: customer, text: "三份测试材料已核对" };
}
