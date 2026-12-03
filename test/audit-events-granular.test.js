import assert from "node:assert/strict";
import test from "node:test";

import { audit, auditEventLimit, createAuditEvent, pushAuditEvent } from "../server/core/audit.js";

test("audit returns the created event and stores it first", () => {
  const db = { audit: [] };
  const event = audit(db, "41976880-1f1e-4e0d-9083-2429d2733143", "TEST_ACTION", "target-1", { ok: true });

  assert.equal(db.audit[0], event);
  assert.equal(event.actorId, "41976880-1f1e-4e0d-9083-2429d2733143");
  assert.equal(event.action, "TEST_ACTION");
  assert.equal(event.targetId, "target-1");
  assert.deepEqual(event.detail, { ok: true });
});

test("pushAuditEvent preserves the legacy audit event limit", () => {
  const db = { audit: [] };

  for (let index = 0; index < auditEventLimit + 5; index += 1) {
    pushAuditEvent(db, createAuditEvent(null, `ACTION_${index}`, null));
  }

  assert.equal(db.audit.length, auditEventLimit);
  assert.equal(db.audit[0].action, `ACTION_${auditEventLimit + 4}`);
  assert.equal(db.audit.at(-1).action, "ACTION_5");
});
