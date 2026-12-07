// ============================================
// COMPLETE SEASON EXCEL EXPORT TEST SUITE
// Verifies:
// 1. Admin-only security guard (non-admin blocked)
// 2. Sheet name sanitization & Excel 31-char limit
// 3. Complete season aggregation (standard + sprint, voided session, substitutions, team overrides, chat)
// 4. Weekend-wise sheets + master analytical sheets + raw predictions + chat log
// 5. All driver positions (P1-P22), diffs, accuracy pts, bonus pts, timestamps
// ============================================

const assert = require('node:assert/strict');

// Mock minimal browser globals for Node ESM loader
const exportedFiles = [];
global.document = {
  getElementById: () => null,
  querySelector: () => null
};
global.window = {
  __isAdmin: false,
  __signedIn: true,
  __writes: [],
  XLSX: {
    utils: {
      book_new: () => ({ SheetNames: [], Sheets: {} }),
      aoa_to_sheet: (rows) => ({ __rows: rows }),
      book_append_sheet: (wb, ws, name) => {
        wb.SheetNames.push(name);
        wb.Sheets[name] = ws;
      }
    },
    writeFile: (wb, filename) => {
      exportedFiles.push({ wb, filename });
    }
  }
};

async function runTests() {
  console.log('🏁 Starting Complete Season Excel Export Test Suite...\n');

  const {
    sanitizeSheetName,
    formatExportTimestamp,
    buildCompleteSeasonWorkbook,
    exportCompleteSeasonToExcel
  } = await import('../js/season-export.js');

  const { DRIVERS_2026 } = await import('../js/seed.js');
  const { setDocument } = await import('../js/firebase.js');

  // --- Test 1: Sheet name sanitization & uniqueness ---
  console.log('Test 1: Excel sheet name sanitization & 31-char uniqueness');
  const used = new Set();
  const s1 = sanitizeSheetName('R01: Australia / [Test]?*\\', used);
  assert.ok(s1.length <= 31);
  assert.ok(!/[\\/?*[\]:]/.test(s1), 'Should strip forbidden Excel sheet characters');

  const longTitle = 'R22 United Arab Emirates Grand Prix Extra Long';
  const s2 = sanitizeSheetName(longTitle, used);
  const s3 = sanitizeSheetName(longTitle, used);
  assert.ok(s2.length <= 31);
  assert.ok(s3.length <= 31);
  assert.notEqual(s2.toLowerCase(), s3.toLowerCase(), 'Duplicate sheet names must be deduplicated');
  console.log(`✓ Sanitized & deduplicated sheet names: "${s1}", "${s2}", "${s3}"`);

  // --- Test 2: Timestamp formatter ---
  console.log('\nTest 2: Firestore Timestamp, Date, and epoch formatting');
  assert.equal(formatExportTimestamp(null), '-');
  assert.notEqual(formatExportTimestamp({ seconds: 1775000000 }), '-');
  assert.notEqual(formatExportTimestamp({ toDate: () => new Date('2026-06-01T12:00:00Z') }), '-');
  assert.notEqual(formatExportTimestamp(Date.now()), '-');
  console.log('✓ Timestamp formatter handles Firestore & JS date types cleanly');

  // --- Test 3: Admin-only enforcement ---
  console.log('\nTest 3: Admin-only enforcement on exportCompleteSeasonToExcel');
  global.window.__isAdmin = false;
  exportedFiles.length = 0;
  await exportCompleteSeasonToExcel();
  assert.equal(exportedFiles.length, 0, 'Non-admin must NOT be allowed to trigger Complete Season Excel export');
  console.log('✓ Non-admin call blocked cleanly without exporting');

  // --- Test 4: Full Season Workbook Builder (Weekend-wise + Master + Audit sheets) ---
  console.log('\nTest 4: Full season workbook generation with multi-race, sprint, sub, voided session & chat');
  const baseOrder = DRIVERS_2026.map(d => d.id);
  const swapOrder = [...baseOrder];
  [swapOrder[0], swapOrder[1]] = [swapOrder[1], swapOrder[0]]; // P1/P2 swapped

  const races = [
    {
      id: 'r1',
      round: 1,
      name: 'Australian Grand Prix',
      circuit: 'Albert Park',
      country: 'Australia',
      weekendType: 'standard',
      startDate: '06–08 Mar 2026',
      raceDate: '2026-03-08',
      status: 'completed',
      sessionLocks: { quali: true, race: true }
    },
    {
      id: 'r2',
      round: 2,
      name: 'Chinese Grand Prix',
      circuit: 'Shanghai',
      country: 'China',
      weekendType: 'sprint',
      startDate: '13–15 Mar 2026',
      raceDate: '2026-03-15',
      status: 'completed',
      cancelledSessions: { sprint_quali: true },
      driverReplacements: {
        ver: { name: 'Liam Lawson', code: 'LAW2', number: 40, nationality: 'New Zealander', scope: 'weekend', notes: 'Injury cover' }
      }
    }
  ];

  const users = [
    { id: 'u1', displayName: 'Alex Morgan', email: 'alex@example.test', seasonPoints: 1500, lastEventScore: 500, wins: 2 },
    { id: 'u2', displayName: 'Jordan Lee', email: 'jordan@example.test', seasonPoints: 1100, lastEventScore: 400, wins: 0 },
    { id: 'admin', displayName: 'Admin', email: 'admin@example.test', isAdmin: true }
  ];

  const results = [
    { id: 'r1_quali', raceId: 'r1', session: 'quali', order: baseOrder, calculatedAt: Date.now() },
    { id: 'r1_race', raceId: 'r1', session: 'race', order: baseOrder, calculatedAt: Date.now() },
    { id: 'r2_race', raceId: 'r2', session: 'race', order: baseOrder, calculatedAt: Date.now() }
  ];

  const predictions = [
    { id: 'u1_r1_quali', userId: 'u1', raceId: 'r1', session: 'quali', order: baseOrder, lockedAt: Date.now() },
    { id: 'u1_r1_race', userId: 'u1', raceId: 'r1', session: 'race', order: baseOrder, lockedAt: Date.now() },
    { id: 'u2_r1_race', userId: 'u2', raceId: 'r1', session: 'race', order: swapOrder, lockedAt: Date.now() },
    { id: 'u1_r2_race', userId: 'u1', raceId: 'r2', session: 'race', order: baseOrder, lockedAt: Date.now() },
    { id: 'u2_r2_race', userId: 'u2', raceId: 'r2', session: 'race', order: swapOrder } // Draft (unlocked)
  ];

  const teams = [
    { id: 'red_bull', name: 'Red Bull Racing', engine: 'RBPT Ford', color: '#3671C6' }
  ];

  const messages = [
    { id: 'm1', senderId: 'u1', senderName: 'Alex Morgan', text: 'Great season!', timestamp: Date.now() }
  ];

  const { workbook, filename, context } = buildCompleteSeasonWorkbook({
    races,
    users,
    predictions,
    results,
    scores: [], // Empty stored scores to verify complete on-the-fly score computation
    teams,
    messages
  });

  assert.match(filename, /^F1_Predict_2027_Complete_Season_Archive_\d{4}-\d{2}-\d{2}\.xlsx$/);

  const expectedSheets = [
    'Season Overview',
    'Weekend Points Matrix',
    'Player Progression',
    'All Bonuses & Stats',
    'Driver & Team Stats',
    'R01 Australia',
    'R02 China',
    'Raw Predictions Log',
    'Paddock Chat Log'
  ];

  for (const sName of expectedSheets) {
    assert.ok(workbook.SheetNames.includes(sName), `Missing expected sheet: ${sName}`);
  }

  // Verify Season Overview excludes Admin from player standings and includes calculated standings
  const overviewRows = workbook.Sheets['Season Overview'].__rows;
  const overviewFlat = JSON.stringify(overviewRows);
  assert.ok(overviewFlat.includes('Alex Morgan'), 'Overview should include Alex Morgan');
  assert.ok(overviewFlat.includes('Jordan Lee'), 'Overview should include Jordan Lee');
  assert.ok(overviewFlat.includes('Perfect Prediction (P1–P22) (Count)'), 'Overview should break down all bonus counts');

  // Verify Driver & Team Stats reflects Firestore RBPT Ford override & substitution log
  const driverStatsFlat = JSON.stringify(workbook.Sheets['Driver & Team Stats'].__rows);
  assert.ok(driverStatsFlat.includes('RBPT Ford'), 'Driver & Team Stats should reflect live Firestore RBPT Ford engine');
  assert.ok(driverStatsFlat.includes('Injury cover'), 'Driver & Team Stats should log weekend substitution notes');

  // Verify R02 China weekend sheet includes voided session status, substitution, and all session grid breakdowns
  const r2Flat = JSON.stringify(workbook.Sheets['R02 China'].__rows);
  assert.ok(r2Flat.includes('VOIDED / CANCELLED'), 'R02 China sheet should indicate voided Sprint Qualifying');
  assert.ok(r2Flat.includes('Liam Lawson'), 'R02 China sheet should show substitute driver name');
  assert.ok(r2Flat.includes('LAW2'), 'R02 China sheet should show substitute driver code');
  assert.ok(r2Flat.includes('Draft / Open'), 'R02 China sheet should show draft prediction status');
  assert.ok(r2Flat.includes('Exact (0)'), 'R02 China sheet should include driver position diff');

  // Verify Paddock Chat Log contains message
  const chatFlat = JSON.stringify(workbook.Sheets['Paddock Chat Log'].__rows);
  assert.ok(chatFlat.includes('Great season!'), 'Paddock Chat Log should contain saved message');

  // Verify context calculations
  assert.equal(context.players.length, 2, 'Players list should exclude Admin');
  assert.equal(context.players[0].userId, 'u1', 'Alex Morgan should be ranked #1');
  assert.ok(context.players[0].totalPoints > context.players[1].totalPoints);

  // --- Test 5: Admin execution of exportCompleteSeasonToExcel ---
  console.log('\nTest 5: Full exportCompleteSeasonToExcel execution as Admin');
  global.window.__isAdmin = true;
  await setDocument('races', 'r1', races[0]);
  await exportCompleteSeasonToExcel();
  assert.equal(exportedFiles.length, 1, 'Admin export should write exactly 1 workbook file');
  assert.ok(exportedFiles[0].wb.SheetNames.includes('R01 Australia'));
  console.log(`✓ Admin export succeeded: ${exportedFiles[0].filename} (${exportedFiles[0].wb.SheetNames.length} sheets)`);

  console.log('\n🎉 ALL 5 COMPLETE SEASON EXCEL EXPORT TEST SUITES PASSED CLEANLY!\n');
}

runTests().catch(err => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
