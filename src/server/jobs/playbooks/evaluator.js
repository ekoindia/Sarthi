'use strict';

// Pure rule evaluator for Job conditions — no code execution, ever. A condition is
// {field, op, value}; `matches(row, conditions)` ANDs every condition against `row`.
// This is the entire reason a job definition (even a bad/malformed one, or one
// someone pastes in from an external source) can't do anything beyond read data and
// send a templated message: there is no eval(), no Function(), no sandbox to escape.

function compare(actual, op, expected) {
  switch (op) {
    case 'gt':
      return Number(actual) > Number(expected);
    case 'gte':
      return Number(actual) >= Number(expected);
    case 'lt':
      return Number(actual) < Number(expected);
    case 'lte':
      return Number(actual) <= Number(expected);
    case 'eq':
      return String(actual) === String(expected);
    case 'neq':
      return String(actual) !== String(expected);
    case 'contains':
      return String(actual ?? '').toLowerCase().includes(String(expected).toLowerCase());
    default:
      return false;
  }
}

function matches(row, conditions) {
  if (!Array.isArray(conditions) || conditions.length === 0) return false;
  return conditions.every((cond) => {
    const actual = row[cond.field];
    if (actual === undefined || actual === null) return false;
    return compare(actual, cond.op, cond.value);
  });
}

module.exports = { matches, compare };
