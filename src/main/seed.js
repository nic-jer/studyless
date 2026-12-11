// Empty profile for the first start. Personal content (name, calendars, exams) comes from the onboarding.
'use strict';
const { migrate, migrateToV4 } = require('./migrate');

function emptyData() {
  return migrateToV4(migrate({
    settings: { targetRetention: 0.92, maxNewPerDay: 40, dayStartHour: 4, theme: 'system' },
    exams: [], decks: [], cards: [], reviews: [],
  }));
}

module.exports = { emptyData };
