const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROLES } = require("../constants");
const { requireRole } = require("./requireRole");

function createResponse(auth) {
  const response = {
    locals: auth ? { auth } : {},
    statusCode: null,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };

  return response;
}

test("returns 401 when authentication middleware has not set auth context", () => {
  const response = createResponse(null);
  let nextCalled = false;

  requireRole(ROLES.ADMIN)({}, response, () => {
    nextCalled = true;
  });

  assert.equal(response.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("returns 403 when the authenticated user's database role is not allowed", () => {
  const response = createResponse({ user: { role: ROLES.CUSTOMER } });
  let nextCalled = false;

  requireRole(ROLES.ADMIN)({}, response, () => {
    nextCalled = true;
  });

  assert.equal(response.statusCode, 403);
  assert.equal(nextCalled, false);
});

test("continues when the authenticated user's role is allowed", () => {
  const response = createResponse({ user: { role: ROLES.ADMIN } });
  let nextCalled = false;

  requireRole(ROLES.ADMIN)({}, response, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(response.statusCode, null);
});

test("rejects empty or unknown role configuration", () => {
  assert.throws(() => requireRole(), /one or more valid roles/);
  assert.throws(() => requireRole("owner"), /one or more valid roles/);
});
