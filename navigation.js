'use strict';

// Native diff navigation wraps to the opposite end at a file boundary.
function crossedBoundary(beforeLine, afterLine, direction) {
  return direction === 1 ? afterLine <= beforeLine : afterLine >= beforeLine;
}

function adjacent(entries, index, direction) {
  const result = [];
  for (let i = index + direction; i >= 0 && i < entries.length; i += direction) {
    result.push(entries[i]);
  }
  return result;
}

module.exports = { crossedBoundary, adjacent };
