const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  ACTUAL_WEIGHT_MAX,
  calculateFinalFee,
  hasCompleteActualWeights,
} = require("./finalFee");

test("calculates final fee from actual weights and saved unit prices", () => {
  const fee = calculateFinalFee([
    { actualWeight: 4, unitPrice: 3.33 },
    { actualWeight: 2.5, unitPrice: 12.55 },
  ]);

  assert.equal(fee, 44.7);
});

test("rounds the final fee to two decimal places", () => {
  const fee = calculateFinalFee([
    { actualWeight: 1.115, unitPrice: 3 },
    { actualWeight: 0.333, unitPrice: 7.77 },
  ]);

  assert.equal(fee, 5.93);
});

test("returns null when any actual weight is missing or invalid", () => {
  const invalidCases = [
    [],
    [{ actualWeight: undefined, unitPrice: 5 }],
    [{ actualWeight: null, unitPrice: 5 }],
    [{ actualWeight: 0, unitPrice: 5 }],
    [{ actualWeight: -2, unitPrice: 5 }],
    [{ actualWeight: Number.NaN, unitPrice: 5 }],
    [{ actualWeight: ACTUAL_WEIGHT_MAX + 1, unitPrice: 5 }],
    [{ actualWeight: 3, unitPrice: Number.NaN }],
    [
      { actualWeight: 3, unitPrice: 4 },
      { actualWeight: undefined, unitPrice: 9 },
    ],
  ];

  for (const categories of invalidCases) {
    assert.equal(hasCompleteActualWeights(categories), false);
    assert.equal(calculateFinalFee(categories), null);
  }
});

test("ignores extra fields such as a client-supplied fee or price", () => {
  const fee = calculateFinalFee([
    { actualWeight: 3, unitPrice: 4, finalFee: 1, price: 0 },
    { actualWeight: 2, unitPrice: 5.5, finalFee: 999 },
  ]);

  assert.equal(fee, 23);
});

test("accepts the maximum actual weight", () => {
  assert.equal(
    calculateFinalFee([{ actualWeight: ACTUAL_WEIGHT_MAX, unitPrice: 1 }]),
    ACTUAL_WEIGHT_MAX
  );
});
