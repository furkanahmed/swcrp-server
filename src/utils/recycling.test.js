const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  areAllCategoriesProcessed,
  isValidRecyclingStatus,
  roundWeight,
  validateRecyclingWeights,
} = require("./recycling");

test("rounds recycling weights to three decimal places", () => {
  assert.equal(roundWeight(15.12345), 15.123);
  assert.equal(roundWeight(5.00049), 5);
  assert.equal(roundWeight(0.1 + 0.2), 0.3);
});

test("accepts recyclable + non-recyclable weights that equal actual weight", () => {
  assert.deepEqual(
    validateRecyclingWeights({
      actualWeight: 20,
      recyclableWeight: 15,
      nonRecyclableWeight: 5,
    }),
    { recyclableWeight: 15, nonRecyclableWeight: 5, error: null }
  );

  assert.deepEqual(
    validateRecyclingWeights({
      actualWeight: 12.5,
      recyclableWeight: "10.25",
      nonRecyclableWeight: "2.25",
    }),
    { recyclableWeight: 10.25, nonRecyclableWeight: 2.25, error: null }
  );
});

test("allows an entirely non-recyclable category", () => {
  assert.deepEqual(
    validateRecyclingWeights({
      actualWeight: 4,
      recyclableWeight: 0,
      nonRecyclableWeight: 4,
    }),
    { recyclableWeight: 0, nonRecyclableWeight: 4, error: null }
  );
});

test("rejects weight splits that do not match the actual collected weight", () => {
  const result = validateRecyclingWeights({
    actualWeight: 20,
    recyclableWeight: 15,
    nonRecyclableWeight: 4,
  });
  assert.equal(result.recyclableWeight, 15);
  assert.equal(result.nonRecyclableWeight, 4);
  assert.match(result.error, /add up/i);
});

test("rejects missing, invalid, negative or excessive recycling weights", () => {
  assert.match(
    validateRecyclingWeights({
      actualWeight: 20,
      recyclableWeight: "",
      nonRecyclableWeight: 5,
    }).error,
    /valid recyclable/i
  );
  assert.match(
    validateRecyclingWeights({
      actualWeight: 20,
      recyclableWeight: "abc",
      nonRecyclableWeight: 5,
    }).error,
    /valid recyclable/i
  );
  assert.match(
    validateRecyclingWeights({
      actualWeight: 20,
      recyclableWeight: -1,
      nonRecyclableWeight: 21,
    }).error,
    /negative/i
  );
  assert.match(
    validateRecyclingWeights({
      actualWeight: 20,
      recyclableWeight: 25,
      nonRecyclableWeight: 0,
    }).error,
    /exceed/i
  );
  assert.match(
    validateRecyclingWeights({
      actualWeight: 0,
      recyclableWeight: 0,
      nonRecyclableWeight: 0,
    }).error,
    /actual collected weight/i
  );
});

test("only PENDING and PROCESSED are valid recycling statuses", () => {
  assert.equal(isValidRecyclingStatus("PENDING"), true);
  assert.equal(isValidRecyclingStatus("PROCESSED"), true);
  assert.equal(isValidRecyclingStatus("DONE"), false);
  assert.equal(isValidRecyclingStatus(""), false);
  assert.equal(isValidRecyclingStatus(null), false);
});

test("all categories must have processed records matching collected weights", () => {
  const categories = [
    { category: "cat-1", actualWeight: 20 },
    { category: "cat-2", actualWeight: 5 },
  ];
  const processedRecords = [
    {
      category: "cat-1",
      actualWeight: 20,
      recyclableWeight: 15,
      nonRecyclableWeight: 5,
      processingStatus: "PROCESSED",
    },
    {
      category: "cat-2",
      actualWeight: 5,
      recyclableWeight: 0,
      nonRecyclableWeight: 5,
      processingStatus: "PROCESSED",
    },
  ];

  assert.equal(areAllCategoriesProcessed(categories, processedRecords), true);
  assert.equal(
    areAllCategoriesProcessed(categories, [
      processedRecords[0],
      { ...processedRecords[1], processingStatus: "PENDING" },
    ]),
    false
  );
  assert.equal(areAllCategoriesProcessed(categories, [processedRecords[0]]), false);
  assert.equal(
    areAllCategoriesProcessed(categories, [
      { ...processedRecords[0], actualWeight: 19 },
      processedRecords[1],
    ]),
    false
  );
  assert.equal(
    areAllCategoriesProcessed(categories, [
      { ...processedRecords[0], nonRecyclableWeight: 4 },
      processedRecords[1],
    ]),
    false
  );
  assert.equal(areAllCategoriesProcessed([], []), false);
});
