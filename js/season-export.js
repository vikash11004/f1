import { seasonYear } from './season.js';
// ============================================
// F1 PREDICTION LEAGUE — COMPLETE SEASON EXCEL EXPORT
// Admin-only master workbook with weekend-wise sheets & full audit data
// ============================================

import {
  getAllDocuments,
  isAdmin,
  ADMIN_UID,
  auth
} from './firebase.js';
import {
  TEAMS_2026,
  seasonDrivers,
  SESSION_KEYS,
  SESSION_LABELS,
  SESSION_FULL_LABELS,
  getTeamById,
  updateTeamsCache,
  isSessionLocked,
  isSessionUnlockedByAdmin
} from './seed.js';
import {
  getDriver,
  getRaceReplacements,
  setRaceDriverContext,
  clearRaceDriverContext
} from './drivers.js';
import { calculateSessionScore, BONUS_CONDITIONS } from './scoring.js';
import { showToast } from './ui.js';
import { ensureXLSXLoaded } from './export.js';

/**
 * Format any Firestore Timestamp, Date, number, or string into a readable local date/time string.
 * @param {*} ts
 * @param {string} [fallback='-']
 * @returns {string}
 */
export function formatExportTimestamp(ts, fallback = '-') {
  if (!ts) return fallback;
  try {
    let dateObj = null;
    if (typeof ts.toDate === 'function') {
      dateObj = ts.toDate();
    } else if (typeof ts.seconds === 'number') {
      dateObj = new Date(ts.seconds * 1000);
    } else if (ts instanceof Date) {
      dateObj = ts;
    } else {
      dateObj = new Date(ts);
    }
    if (dateObj && !isNaN(dateObj.getTime())) {
      return dateObj.toLocaleString();
    }
  } catch (e) {
    // ignore parse errors
  }
  return fallback;
}

/**
 * Convert Firestore timestamp or numeric/string value into epoch ms for sorting.
 * @param {*} ts
 * @returns {number}
 */
function timestampToMs(ts) {
  if (!ts) return 0;
  try {
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    if (ts instanceof Date) return ts.getTime();
    const d = new Date(ts);
    return isNaN(d.getTime()) ? 0 : d.getTime();
  } catch {
    return 0;
  }
}

/**
 * Ensure worksheet names comply with Excel 31-char limit, forbidden char rules, and uniqueness.
 * @param {string} rawName
 * @param {Set<string>} usedLowerNames
 * @returns {string}
 */
export function sanitizeSheetName(rawName, usedLowerNames = new Set()) {
  let cleaned = String(rawName || 'Sheet')
    .replace(/[\\/?*[\]:]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) cleaned = 'Sheet';

  let candidate = cleaned.slice(0, 31).trim();
  let suffix = 2;
  while (usedLowerNames.has(candidate.toLowerCase())) {
    const tag = ` (${suffix})`;
    candidate = cleaned.slice(0, Math.max(1, 31 - tag.length)).trim() + tag;
    suffix++;
  }
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Compute reasonable Excel column widths from a 2D array of rows.
 * @param {Array<Array<*>>} rows
 * @param {number} [minWidth=8]
 * @param {number} [maxWidth=38]
 * @returns {Array<{ wch: number }>}
 */
function computeColumnWidths(rows, minWidth = 8, maxWidth = 38) {
  const widths = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    // Skip top title banner row (index 0) when single-cell title is very wide
    if (r === 0 && row.length === 1) continue;
    for (let c = 0; c < row.length; c++) {
      const val = row[c];
      if (val === null || val === undefined) continue;
      const len = String(val).length + 2;
      if (!widths[c] || len > widths[c]) {
        widths[c] = len;
      }
    }
  }
  return widths.map(w => ({ wch: Math.max(minWidth, Math.min(maxWidth, w || minWidth)) }));
}

/**
 * Append a 2D array as a formatted sheet with auto-fitted columns.
 */
function appendSheet(workbook, usedNames, rawTitle, rows, customCols = null) {
  const sheetName = sanitizeSheetName(rawTitle, usedNames);
  const sheet = window.XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = customCols || computeColumnWidths(rows);
  window.XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  return sheetName;
}

/**
 * Format a driver label with race context (including substitution badge if active).
 */
function formatDriverCompact(driverId, race = null) {
  if (!driverId) return '-';
  const d = getDriver(driverId, race);
  if (!d) return String(driverId);
  return d.isReplacement ? `${d.code} - ${d.name} [SUB]` : `${d.code} - ${d.name}`;
}

/**
 * Build a clean Excel tab label for a race weekend (e.g., "R01 Australia").
 */
function getWeekendSheetTitle(race) {
  const roundStr = `R${String(race.round || 0).padStart(2, '0')}`;
  const label = race.country || race.name?.replace(/Grand Prix/i, '').trim() || `Round ${race.round}`;
  return `${roundStr} ${label}`;
}

/**
 * Count diff buckets (Exact 0 through 5 and >5) from a driverScores array.
 */
function summarizeDiffBuckets(driverScores = []) {
  const counts = { d0: 0, d1: 0, d2: 0, d3: 0, d4: 0, d5: 0, miss: 0 };
  for (const ds of driverScores) {
    const diff = Number(ds?.diff);
    if (!Number.isFinite(diff)) continue;
    if (diff === 0) counts.d0++;
    else if (diff === 1) counts.d1++;
    else if (diff === 2) counts.d2++;
    else if (diff === 3) counts.d3++;
    else if (diff === 4) counts.d4++;
    else if (diff === 5) counts.d5++;
    else counts.miss++;
  }
  return counts;
}

/**
 * Build normalized, cross-linked season data from raw Firestore collections.
 * Pure aggregation helper — also directly testable without browser DOM.
 */
export function buildSeasonArchiveContext({
  races = [],
  users = [],
  predictions = [],
  results = [],
  scores = [],
  teams = [],
  messages = []
}) {
  if (Array.isArray(teams) && teams.length > 0) {
    updateTeamsCache(teams);
  }

  const sortedRaces = [...races].sort((a, b) => (Number(a.round) || 0) - (Number(b.round) || 0));

  // Build user map across all users
  const userMap = {};
  for (const u of users) {
    if (u && u.id) userMap[u.id] = u;
  }

  // Ensure any userId appearing in predictions or scores has an entry in userMap
  const isUserAdmin = (uid, u) => uid === ADMIN_UID || Boolean(u?.isAdmin) || u?.role === 'admin';
  const playerIdsSet = new Set();
  for (const u of users) {
    if (u?.id && !isUserAdmin(u.id, u)) {
      playerIdsSet.add(u.id);
    }
  }
  for (const p of predictions) {
    if (p?.userId && !isUserAdmin(p.userId, userMap[p.userId])) {
      playerIdsSet.add(p.userId);
      if (!userMap[p.userId]) {
        userMap[p.userId] = { id: p.userId, displayName: p.userName || `Player (${p.userId.slice(0, 6)})`, email: '' };
      }
    }
  }
  for (const s of scores) {
    if (s?.userId && !isUserAdmin(s.userId, userMap[s.userId])) {
      playerIdsSet.add(s.userId);
      if (!userMap[s.userId]) {
        userMap[s.userId] = { id: s.userId, displayName: `Player (${s.userId.slice(0, 6)})`, email: '' };
      }
    }
  }

  // Index official results by `${raceId}_${session}`
  const resultsMap = {};
  for (const r of results) {
    const key = r.raceId && r.session ? `${r.raceId}_${r.session}` : r.id;
    if (key) resultsMap[key] = r;
  }

  // Index predictions by `${raceId}_${session}`
  const predsBySession = {};
  for (const p of predictions) {
    if (!p?.raceId || !p?.session) continue;
    const key = `${p.raceId}_${p.session}`;
    if (!predsBySession[key]) predsBySession[key] = [];
    predsBySession[key].push(p);
  }

  // Index stored scores by `${userId}_${raceId}_${session}`
  const storedScoresMap = {};
  for (const s of scores) {
    if (!s?.userId || !s?.raceId || !s?.session) continue;
    storedScoresMap[`${s.userId}_${s.raceId}_${s.session}`] = s;
  }

  // Resolve complete score matrix (stored score merged/backfilled with calculateSessionScore)
  const resolvedScores = {}; // `${userId}_${raceId}_${session}` -> scoreObj
  const sessionWinners = {}; // `${raceId}_${session}` -> { maxPts, winners: Set<userId> }
  const driverSeasonStats = {};
  for (const d of seasonDrivers) {
    driverSeasonStats[d.id] = {
      driverId: d.id,
      officialStarts: 0,
      officialWins: 0,
      officialPodiums: 0,
      officialTop5: 0,
      officialPosSum: 0,
      predictedCount: 0,
      predictedP1Count: 0,
      predictedPosSum: 0,
      totalFantasyPts: 0
    };
  }

  const allSessionRecords = []; // chronological list of sessions

  for (const race of sortedRaces) {
    setRaceDriverContext(race);
    const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;

    for (const sessKey of sessions) {
      const key = `${race.id}_${sessKey}`;
      const resDoc = resultsMap[key] || null;
      const officialOrder = Array.isArray(resDoc?.order) && resDoc.order.length > 0 ? resDoc.order : null;
      const sessionPreds = (predsBySession[key] || []).filter(p => Array.isArray(p.order) && p.order.length > 0);
      const isVoided = race.cancelledSessions?.[sessKey] === true;

      // Aggregate official driver stats
      if (officialOrder && officialOrder.length === 22 && !isVoided) {
        officialOrder.forEach((driverId, idx) => {
          const st = driverSeasonStats[driverId];
          if (!st) return;
          st.officialStarts++;
          st.officialPosSum += idx + 1;
          if (idx === 0) st.officialWins++;
          if (idx < 3) st.officialPodiums++;
          if (idx < 5) st.officialTop5++;
        });
      }

      sessionWinners[key] = { maxPts: 0, winners: new Set() };

      // Build resolved scores for every player with prediction OR stored score
      const involvedUserIds = new Set(sessionPreds.map(p => p.userId));
      for (const sKey of Object.keys(storedScoresMap)) {
        const s = storedScoresMap[sKey];
        if (s.raceId === race.id && s.session === sessKey) {
          involvedUserIds.add(s.userId);
        }
      }

      for (const uid of involvedUserIds) {
        const pred = sessionPreds.find(p => p.userId === uid) || null;
        const stored = storedScoresMap[`${uid}_${race.id}_${sessKey}`] || null;
        let computed = null;
        if (officialOrder && officialOrder.length === 22 && pred && pred.order.length === 22) {
          computed = calculateSessionScore(pred.order, officialOrder, sessKey);
        }

        // Track predicted driver popularity
        if (pred && pred.order.length > 0 && !isVoided) {
          pred.order.forEach((driverId, idx) => {
            const st = driverSeasonStats[driverId];
            if (!st) return;
            st.predictedCount++;
            st.predictedPosSum += idx + 1;
            if (idx === 0) st.predictedP1Count++;
          });
        }

        if (stored || computed) {
          const merged = {
            userId: uid,
            raceId: race.id,
            session: sessKey,
            totalPoints: stored?.totalPoints ?? computed?.totalPoints ?? 0,
            accuracyPoints: stored?.accuracyPoints ?? computed?.accuracyPoints ?? 0,
            bonusPoints: stored?.bonusPoints ?? computed?.bonusPoints ?? 0,
            driverScores: (stored?.driverScores && stored.driverScores.length > 0) ? stored.driverScores : (computed?.driverScores || []),
            bonuses: (stored?.bonuses && stored.bonuses.length > 0) ? stored.bonuses : (computed?.bonuses || []),
            calculatedAt: stored?.calculatedAt || resDoc?.calculatedAt || null
          };
          merged.diffBuckets = summarizeDiffBuckets(merged.driverScores);
          resolvedScores[`${uid}_${race.id}_${sessKey}`] = merged;

          // Driver fantasy points aggregation (for non-admin players)
          if (!isUserAdmin(uid, userMap[uid]) && !isVoided) {
            for (const ds of merged.driverScores) {
              if (driverSeasonStats[ds.driverId]) {
                driverSeasonStats[ds.driverId].totalFantasyPts += Number(ds.points) || 0;
              }
            }
          }

          if (!isUserAdmin(uid, userMap[uid]) && !isVoided && merged.totalPoints > 0) {
            if (merged.totalPoints > sessionWinners[key].maxPts) {
              sessionWinners[key] = { maxPts: merged.totalPoints, winners: new Set([uid]) };
            } else if (merged.totalPoints === sessionWinners[key].maxPts) {
              sessionWinners[key].winners.add(uid);
            }
          }
        }
      }

      allSessionRecords.push({
        race,
        session: sessKey,
        resDoc,
        officialOrder,
        predictions: sessionPreds,
        isVoided
      });
    }
  }
  clearRaceDriverContext();

  // Initialize player season stats
  const playerSeasonStats = {};
  for (const uid of playerIdsSet) {
    const u = userMap[uid] || {};
    playerSeasonStats[uid] = {
      userId: uid,
      displayName: u.displayName || 'Player',
      email: u.email || '',
      firestoreSeasonPoints: Number(u.seasonPoints) || 0,
      firestoreLastEventScore: Number(u.lastEventScore) || 0,
      firestoreWins: Number(u.wins) || 0,
      createdAt: u.createdAt || null,
      totalPoints: 0,
      accuracyPoints: 0,
      bonusPoints: 0,
      sessionWins: 0,
      weekendWins: 0,
      predictionsSubmitted: 0,
      predictionsLocked: 0,
      sessionsScored: 0,
      bestSessionScore: null,
      worstSessionScore: null,
      diffBuckets: { d0: 0, d1: 0, d2: 0, d3: 0, d4: 0, d5: 0, miss: 0 },
      bonusesEarnedCount: Object.fromEntries(BONUS_CONDITIONS.map(b => [b.id, 0])),
      bonusesEarnedPts: Object.fromEntries(BONUS_CONDITIONS.map(b => [b.id, 0]))
    };
  }

  // Weekend aggregation & Championship Progression
  const weekendSummaries = {}; // raceId -> { [uid]: { ... } }
  const weekendWinners = {}; // raceId -> { maxPts, winners: Set<uid> }
  const progressionByRace = {}; // raceId -> sorted standings array after this round
  const runningTotals = {};
  for (const uid of playerIdsSet) {
    runningTotals[uid] = { total: 0, acc: 0, bonus: 0, wins: 0 };
  }

  for (const race of sortedRaces) {
    const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
    weekendSummaries[race.id] = {};
    weekendWinners[race.id] = { maxPts: 0, winners: new Set() };

    for (const uid of playerIdsSet) {
      const ws = {
        userId: uid,
        sessionPts: {},
        sessionAcc: {},
        sessionBonus: {},
        totalPts: 0,
        accPts: 0,
        bonusPts: 0,
        sessionWins: 0,
        exactHits: 0,
        predsSubmitted: 0,
        predsLocked: 0,
        sessionsScored: 0
      };

      for (const s of sessions) {
        const key = `${race.id}_${s}`;
        const pred = (predsBySession[key] || []).find(p => p.userId === uid);
        if (pred && Array.isArray(pred.order) && pred.order.length > 0) {
          ws.predsSubmitted++;
          playerSeasonStats[uid].predictionsSubmitted++;
          if (pred.lockedAt) {
            ws.predsLocked++;
            playerSeasonStats[uid].predictionsLocked++;
          }
        }

        const sc = resolvedScores[`${uid}_${race.id}_${s}`];
        if (sc) {
          ws.sessionPts[s] = sc.totalPoints;
          ws.sessionAcc[s] = sc.accuracyPoints;
          ws.sessionBonus[s] = sc.bonusPoints;
          ws.totalPts += Number(sc.totalPoints) || 0;
          ws.accPts += Number(sc.accuracyPoints) || 0;
          ws.bonusPts += Number(sc.bonusPoints) || 0;
          ws.exactHits += sc.diffBuckets?.d0 || 0;
          ws.sessionsScored++;

          const ps = playerSeasonStats[uid];
          ps.totalPoints += Number(sc.totalPoints) || 0;
          ps.accuracyPoints += Number(sc.accuracyPoints) || 0;
          ps.bonusPoints += Number(sc.bonusPoints) || 0;
          ps.sessionsScored++;

          if (!ps.bestSessionScore || sc.totalPoints > ps.bestSessionScore.pts) {
            ps.bestSessionScore = {
              pts: sc.totalPoints,
              label: `R${String(race.round).padStart(2, '0')} ${race.name} (${SESSION_LABELS[s] || s})`
            };
          }
          if (!ps.worstSessionScore || sc.totalPoints < ps.worstSessionScore.pts) {
            ps.worstSessionScore = {
              pts: sc.totalPoints,
              label: `R${String(race.round).padStart(2, '0')} ${race.name} (${SESSION_LABELS[s] || s})`
            };
          }

          for (const bk of Object.keys(ps.diffBuckets)) {
            ps.diffBuckets[bk] += sc.diffBuckets?.[bk] || 0;
          }

          for (const b of sc.bonuses || []) {
            if (b.earned) {
              ps.bonusesEarnedCount[b.id] = (ps.bonusesEarnedCount[b.id] || 0) + 1;
              ps.bonusesEarnedPts[b.id] = (ps.bonusesEarnedPts[b.id] || 0) + (Number(b.points) || 0);
            }
          }

          if (sessionWinners[key]?.winners.has(uid)) {
            ws.sessionWins++;
            ps.sessionWins++;
            runningTotals[uid].wins++;
          }

          runningTotals[uid].total += Number(sc.totalPoints) || 0;
          runningTotals[uid].acc += Number(sc.accuracyPoints) || 0;
          runningTotals[uid].bonus += Number(sc.bonusPoints) || 0;
        }
      }

      weekendSummaries[race.id][uid] = ws;
      if (ws.totalPts > 0) {
        if (ws.totalPts > weekendWinners[race.id].maxPts) {
          weekendWinners[race.id] = { maxPts: ws.totalPts, winners: new Set([uid]) };
        } else if (ws.totalPts === weekendWinners[race.id].maxPts) {
          weekendWinners[race.id].winners.add(uid);
        }
      }
    }

    for (const wUid of weekendWinners[race.id].winners) {
      if (playerSeasonStats[wUid]) {
        playerSeasonStats[wUid].weekendWins++;
      }
    }

    // Snapshot cumulative championship standings after this weekend
    const snapshot = [...playerIdsSet].map(uid => ({
      userId: uid,
      displayName: playerSeasonStats[uid].displayName,
      weekendPts: weekendSummaries[race.id][uid].totalPts,
      cumPts: runningTotals[uid].total,
      cumAcc: runningTotals[uid].acc,
      cumBonus: runningTotals[uid].bonus,
      wins: runningTotals[uid].wins
    })).sort((a, b) => {
      if (b.cumPts !== a.cumPts) return b.cumPts - a.cumPts;
      if (b.cumAcc !== a.cumAcc) return b.cumAcc - a.cumAcc;
      return a.displayName.localeCompare(b.displayName);
    });

    const leaderCum = snapshot[0]?.cumPts || 0;
    snapshot.forEach((row, idx) => {
      row.rank = idx + 1;
      row.gap = idx === 0 ? 0 : row.cumPts - leaderCum;
    });
    progressionByRace[race.id] = snapshot;
  }

  // Final ordered players list (by calculated total desc, fallback to firestoreSeasonPoints)
  const orderedPlayers = Object.values(playerSeasonStats).sort((a, b) => {
    const ptsA = a.sessionsScored > 0 ? a.totalPoints : a.firestoreSeasonPoints;
    const ptsB = b.sessionsScored > 0 ? b.totalPoints : b.firestoreSeasonPoints;
    if (ptsB !== ptsA) return ptsB - ptsA;
    if (b.accuracyPoints !== a.accuracyPoints) return b.accuracyPoints - a.accuracyPoints;
    return a.displayName.localeCompare(b.displayName);
  });

  // Sort messages chronologically
  const sortedMessages = [...messages].sort((a, b) => {
    const tA = timestampToMs(a.timestamp || a.createdAt);
    const tB = timestampToMs(b.timestamp || b.createdAt);
    return tA - tB;
  });

  return {
    races: sortedRaces,
    userMap,
    players: orderedPlayers,
    resultsMap,
    predsBySession,
    resolvedScores,
    sessionWinners,
    weekendSummaries,
    weekendWinners,
    progressionByRace,
    playerSeasonStats,
    driverSeasonStats,
    allSessionRecords,
    messages: sortedMessages
  };
}

/**
 * Sheet 1: Season Overview (Executive Summary, Final Standings, Calendar & Winners)
 */
function buildSeasonOverviewSheet(ctx, weekendTabNames) {
  const { races, players, allSessionRecords, resolvedScores, weekendSummaries, weekendWinners } = ctx;

  const completedRaces = races.filter(r => r.status === 'completed').length;
  const confirmedSessions = allSessionRecords.filter(s => s.officialOrder && s.officialOrder.length === 22).length;
  const voidedSessions = allSessionRecords.filter(s => s.isVoided).length;
  const totalPreds = allSessionRecords.reduce((sum, s) => sum + s.predictions.length, 0);
  const lockedPreds = allSessionRecords.reduce((sum, s) => sum + s.predictions.filter(p => p.lockedAt).length, 0);

  let topSessionRecord = null;
  for (const sc of Object.values(resolvedScores)) {
    if (sc.userId === ADMIN_UID) continue;
    if (!topSessionRecord || sc.totalPoints > topSessionRecord.totalPoints) {
      topSessionRecord = sc;
    }
  }
  const topSessionRace = topSessionRecord ? races.find(r => r.id === topSessionRecord.raceId) : null;
  const topSessionPlayer = topSessionRecord ? (ctx.userMap[topSessionRecord.userId]?.displayName || 'Player') : '-';

  let topWeekendInfo = { pts: 0, label: '-', player: '-' };
  for (const r of races) {
    const ww = weekendWinners[r.id];
    if (ww && ww.maxPts > topWeekendInfo.pts) {
      const names = [...ww.winners].map(uid => ctx.userMap[uid]?.displayName || 'Player').join(', ');
      topWeekendInfo = { pts: ww.maxPts, label: `R${String(r.round).padStart(2, '0')} ${r.name}`, player: names };
    }
  }

  const leaderPts = players[0] ? (players[0].sessionsScored > 0 ? players[0].totalPoints : players[0].firestoreSeasonPoints) : 0;

  const rows = [
    [`FORMULA 1 PREDICTION LEAGUE — COMPLETE ${seasonYear} SEASON MASTER ARCHIVE`],
    [`Exported At: ${new Date().toLocaleString()}`],
    [`Exported By: Admin (${auth.currentUser?.email || ADMIN_UID})`],
    [],
    ["SEASON EXECUTIVE SUMMARY"],
    ["Metric", "Value", "Notes"],
    ["Total Grand Prix Weekends", races.length, `${completedRaces} Completed · ${races.filter(r => r.status === 'active').length} Active · ${races.filter(r => r.status === 'upcoming').length} Upcoming`],
    ["Total Scheduled Sessions", allSessionRecords.length, `${confirmedSessions} Official Results Confirmed · ${voidedSessions} Voided/Cancelled`],
    ["Registered Players (Non-Admin)", players.length, "All players included in championship standings"],
    ["Total Predictions Submitted", totalPreds, `${lockedPreds} Locked · ${totalPreds - lockedPreds} Draft / Open`],
    ["Highest Single Session Score", topSessionRecord ? topSessionRecord.totalPoints : 0, topSessionRecord ? `${topSessionPlayer} — ${topSessionRace?.name || topSessionRecord.raceId} (${SESSION_FULL_LABELS[topSessionRecord.session] || topSessionRecord.session})` : "-"],
    ["Highest Single Weekend Score", topWeekendInfo.pts, `${topWeekendInfo.player} — ${topWeekendInfo.label}`],
    [],
    ["FINAL SEASON CHAMPIONSHIP STANDINGS (COMPLETE BREAKDOWN)"],
    [
      "Rank",
      "Player Name",
      "Email",
      "User UID",
      "Calculated Season Pts",
      "Firestore Season Pts",
      "Accuracy Pts",
      "Bonus Pts",
      "Gap to Leader",
      "Last Event Score",
      "Session Wins",
      "Weekend Wins",
      "Predictions Submitted",
      "Locked Predictions",
      "Sessions Scored",
      "Avg Pts / Session",
      "Best Session Score",
      "Best Session Event",
      "Worst Session Score",
      "Worst Session Event",
      "Exact Hits (Diff 0)",
      "Off by 1",
      "Off by 2",
      "Off by 3",
      "Off by 4",
      "Off by 5",
      "Miss (>5)",
      ...BONUS_CONDITIONS.map(b => `${b.label} (Count)`),
      ...BONUS_CONDITIONS.map(b => `${b.label} (Pts)`),
      "Account Created"
    ]
  ];

  players.forEach((p, idx) => {
    const effectiveTotal = p.sessionsScored > 0 ? p.totalPoints : p.firestoreSeasonPoints;
    const gap = idx === 0 ? 0 : effectiveTotal - leaderPts;
    const avgPts = p.sessionsScored > 0 ? Number((p.totalPoints / p.sessionsScored).toFixed(2)) : 0;

    rows.push([
      idx + 1,
      p.displayName,
      p.email || '-',
      p.userId,
      p.totalPoints,
      p.firestoreSeasonPoints,
      p.accuracyPoints,
      p.bonusPoints,
      gap === 0 ? 'LEADER' : gap,
      p.firestoreLastEventScore,
      p.sessionWins,
      p.weekendWins,
      p.predictionsSubmitted,
      p.predictionsLocked,
      p.sessionsScored,
      avgPts,
      p.bestSessionScore ? p.bestSessionScore.pts : 0,
      p.bestSessionScore ? p.bestSessionScore.label : '-',
      p.worstSessionScore ? p.worstSessionScore.pts : 0,
      p.worstSessionScore ? p.worstSessionScore.label : '-',
      p.diffBuckets.d0,
      p.diffBuckets.d1,
      p.diffBuckets.d2,
      p.diffBuckets.d3,
      p.diffBuckets.d4,
      p.diffBuckets.d5,
      p.diffBuckets.miss,
      ...BONUS_CONDITIONS.map(b => p.bonusesEarnedCount[b.id] || 0),
      ...BONUS_CONDITIONS.map(b => p.bonusesEarnedPts[b.id] || 0),
      formatExportTimestamp(p.createdAt)
    ]);
  });

  rows.push([]);
  rows.push([`COMPLETE ${seasonYear} RACE CALENDAR & WEEKEND WINNERS`]);
  rows.push([
    "Round",
    "Race ID",
    "Grand Prix",
    "Circuit",
    "Country",
    "Weekend Type",
    "Weekend Dates",
    "Race Date (ISO)",
    "Status",
    "Scheduled Sessions",
    "Confirmed Results",
    "Voided Sessions",
    "Driver Substitutions",
    "Total Predictions",
    "Weekend Winner(s)",
    "Winning Weekend Pts",
    "Weekend Sheet Tab"
  ]);

  races.forEach(r => {
    const sessions = SESSION_KEYS[r.weekendType] || SESSION_KEYS.standard;
    const confirmedCount = sessions.filter(s => Boolean(ctx.resultsMap[`${r.id}_${s}`]?.order?.length)).length;
    const voidedList = sessions.filter(s => r.cancelledSessions?.[s] === true).map(s => SESSION_LABELS[s] || s);
    const reps = getRaceReplacements(r);
    const repDesc = reps.length > 0
      ? reps.map(rep => `${rep.originalDriver?.code || rep.driverId} -> ${rep.replacement.code || rep.replacement.name} (${rep.replacement.scope || 'weekend'})`).join('; ')
      : 'None';
    const predTotal = sessions.reduce((sum, s) => sum + ((ctx.predsBySession[`${r.id}_${s}`] || []).length), 0);
    const ww = weekendWinners[r.id];
    const winnerNames = ww && ww.winners.size > 0
      ? [...ww.winners].map(uid => ctx.userMap[uid]?.displayName || 'Player').join(', ')
      : '-';

    rows.push([
      r.round,
      r.id,
      r.name,
      r.circuit || '-',
      r.country || '-',
      (r.weekendType || 'standard').toUpperCase(),
      r.startDate || '-',
      r.raceDate || '-',
      (r.status || 'upcoming').toUpperCase(),
      sessions.map(s => SESSION_LABELS[s] || s).join(', '),
      `${confirmedCount}/${sessions.length}`,
      voidedList.length > 0 ? voidedList.join(', ') : 'None',
      repDesc,
      predTotal,
      winnerNames,
      ww ? ww.maxPts : 0,
      weekendTabNames[r.id] || getWeekendSheetTitle(r)
    ]);
  });

  return rows;
}

/**
 * Sheet 2: Weekend Points Matrix & Complete Session-by-Session Ledger
 */
function buildWeekendPointsMatrixSheet(ctx) {
  const { races, players, allSessionRecords, resolvedScores, weekendSummaries, weekendWinners, sessionWinners } = ctx;

  const rows = [
    ["FORMULA 1 PREDICTION LEAGUE — WEEKEND-BY-WEEKEND & SESSION POINTS MATRIX"],
    [`Season Coverage: ${races.length} Grand Prix Weekends · ${allSessionRecords.length} Sessions · ${players.length} Players`],
    [],
    ["TABLE 1: WEEKEND TOTAL POINTS PER PLAYER (ROUND 1 TO FINAL ROUND)"],
    [
      "Round",
      "Grand Prix",
      "Weekend Type",
      "Status",
      "Weekend Winner(s)",
      "Top Weekend Pts",
      ...players.map(p => `${p.displayName} (Total)`),
      ...players.map(p => `${p.displayName} (Acc / Bon)`)
    ]
  ];

  for (const r of races) {
    const ww = weekendWinners[r.id];
    const winnerNames = ww && ww.winners.size > 0
      ? [...ww.winners].map(uid => ctx.userMap[uid]?.displayName || 'Player').join(', ')
      : '-';

    rows.push([
      `R${String(r.round).padStart(2, '0')}`,
      r.name,
      (r.weekendType || 'standard').toUpperCase(),
      (r.status || 'upcoming').toUpperCase(),
      winnerNames,
      ww ? ww.maxPts : 0,
      ...players.map(p => weekendSummaries[r.id]?.[p.userId]?.totalPts ?? 0),
      ...players.map(p => {
        const ws = weekendSummaries[r.id]?.[p.userId];
        return ws ? `${ws.accPts} / ${ws.bonusPts}` : '0 / 0';
      })
    ]);
  }

  // Totals footer
  rows.push([
    "TOTAL",
    "FULL SEASON GRAND TOTAL",
    "-",
    "-",
    players[0]?.displayName || '-',
    players[0]?.totalPoints ?? 0,
    ...players.map(p => p.totalPoints),
    ...players.map(p => `${p.accuracyPoints} / ${p.bonusPoints}`)
  ]);
  rows.push([
    "WINS",
    "TOTAL WEEKEND WINS / SESSION WINS",
    "-",
    "-",
    "-",
    "-",
    ...players.map(p => `${p.weekendWins} Wkd / ${p.sessionWins} Sess`),
    ...players.map(p => `${p.sessionsScored} Scored`)
  ]);

  rows.push([]);
  rows.push(["TABLE 2: SESSION-BY-SESSION CHRONOLOGICAL LEDGER (ALL SESSIONS)"]);
  rows.push([
    "Round",
    "Grand Prix",
    "Session",
    "Status",
    "Official P1",
    "Official P2",
    "Official P3",
    "Session Winner(s)",
    "Top Session Pts",
    ...players.flatMap(p => [`${p.displayName} Pts`, `${p.displayName} Acc`, `${p.displayName} Bon`, `${p.displayName} P1 Pick`])
  ]);

  for (const rec of allSessionRecords) {
    const { race, session, officialOrder, predictions, isVoided } = rec;
    setRaceDriverContext(race);
    const key = `${race.id}_${session}`;
    const sw = sessionWinners[key];
    const swNames = sw && sw.winners.size > 0
      ? [...sw.winners].map(uid => ctx.userMap[uid]?.displayName || 'Player').join(', ')
      : '-';

    const statusStr = isVoided
      ? 'VOIDED'
      : officialOrder
        ? 'CONFIRMED'
        : isSessionUnlockedByAdmin(race, session)
          ? 'UNLOCKED BY ADMIN'
          : isSessionLocked(race, session)
            ? 'LOCKED'
            : 'OPEN';

    const row = [
      `R${String(race.round).padStart(2, '0')}`,
      race.name,
      SESSION_FULL_LABELS[session] || session,
      statusStr,
      officialOrder?.[0] ? formatDriverCompact(officialOrder[0], race) : '-',
      officialOrder?.[1] ? formatDriverCompact(officialOrder[1], race) : '-',
      officialOrder?.[2] ? formatDriverCompact(officialOrder[2], race) : '-',
      swNames,
      sw ? sw.maxPts : 0
    ];

    for (const p of players) {
      const sc = resolvedScores[`${p.userId}_${race.id}_${session}`];
      const pred = predictions.find(pr => pr.userId === p.userId);
      const p1Pick = pred?.order?.[0] ? formatDriverCompact(pred.order[0], race) : '-';
      row.push(
        sc ? sc.totalPoints : (pred ? 0 : '-'),
        sc ? sc.accuracyPoints : (pred ? 0 : '-'),
        sc ? sc.bonusPoints : (pred ? 0 : '-'),
        p1Pick
      );
    }

    rows.push(row);
  }
  clearRaceDriverContext();

  return rows;
}

/**
 * Sheet 3: Player Progression (Cumulative Championship Standings after every weekend)
 */
function buildPlayerProgressionSheet(ctx) {
  const { races, players, progressionByRace } = ctx;

  const rows = [
    ["FORMULA 1 PREDICTION LEAGUE — CHAMPIONSHIP PROGRESSION BY WEEKEND"],
    ["Cumulative championship points, weekend points, rank, and gap to leader after each Grand Prix weekend"],
    [],
    [
      "Round",
      "Grand Prix",
      "Race Status",
      "Leader After Round",
      "Leader Pts",
      ...players.flatMap(p => [
        `${p.displayName} (Wkd Pts)`,
        `${p.displayName} (Cum Pts)`,
        `${p.displayName} (Rank)`,
        `${p.displayName} (Gap)`
      ])
    ]
  ];

  for (const r of races) {
    const snap = progressionByRace[r.id] || [];
    const leader = snap[0];
    const row = [
      `R${String(r.round).padStart(2, '0')}`,
      r.name,
      (r.status || 'upcoming').toUpperCase(),
      leader ? leader.displayName : '-',
      leader ? leader.cumPts : 0
    ];

    for (const p of players) {
      const entry = snap.find(s => s.userId === p.userId);
      row.push(
        entry ? entry.weekendPts : 0,
        entry ? entry.cumPts : 0,
        entry ? `#${entry.rank}` : '-',
        entry ? (entry.gap === 0 ? 'LEADER' : entry.gap) : 0
      );
    }
    rows.push(row);
  }

  return rows;
}

/**
 * Sheet 4: All Bonuses & Accuracy Tier Stats (Per-Player Season Totals + Chronological Session Log)
 */
function buildBonusesAndStatsSheet(ctx) {
  const { players, allSessionRecords, resolvedScores } = ctx;

  const rows = [
    ["FORMULA 1 PREDICTION LEAGUE — ALL BONUSES & ACCURACY DISTRIBUTION"],
    ["Complete breakdown of accuracy tiers (Exact P0 through Off-by-5 & Miss) and all 6 bonus categories"],
    [],
    ["TABLE 1: SEASON TOTALS BY PLAYER"],
    [
      "Player",
      "Sessions Scored",
      "Total Pts",
      "Accuracy Pts",
      "Bonus Pts",
      "Exact (0)",
      "Off by 1",
      "Off by 2",
      "Off by 3",
      "Off by 4",
      "Off by 5",
      "Miss (>5)",
      ...BONUS_CONDITIONS.map(b => `${b.label} (+${b.points})`)
    ]
  ];

  for (const p of players) {
    rows.push([
      p.displayName,
      p.sessionsScored,
      p.totalPoints,
      p.accuracyPoints,
      p.bonusPoints,
      p.diffBuckets.d0,
      p.diffBuckets.d1,
      p.diffBuckets.d2,
      p.diffBuckets.d3,
      p.diffBuckets.d4,
      p.diffBuckets.d5,
      p.diffBuckets.miss,
      ...BONUS_CONDITIONS.map(b => `${p.bonusesEarnedCount[b.id] || 0}x (${p.bonusesEarnedPts[b.id] || 0} pts)`)
    ]);
  }

  rows.push([]);
  rows.push(["TABLE 2: EVERY SCORED SESSION RECORD (CHRONOLOGICAL)"]);
  rows.push([
    "Round",
    "Grand Prix",
    "Session",
    "Player",
    "Player UID",
    "Total Pts",
    "Accuracy Pts",
    "Bonus Pts",
    "Exact (0)",
    "Off 1",
    "Off 2",
    "Off 3",
    "Off 4",
    "Off 5",
    "Miss (>5)",
    ...BONUS_CONDITIONS.map(b => b.label),
    "Prediction Locked At",
    "Score Calculated At"
  ]);

  for (const rec of allSessionRecords) {
    const { race, session, predictions } = rec;
    const sessionScores = Object.values(resolvedScores)
      .filter(sc => sc.raceId === race.id && sc.session === session)
      .sort((a, b) => b.totalPoints - a.totalPoints);

    for (const sc of sessionScores) {
      const pred = predictions.find(pr => pr.userId === sc.userId);
      const u = ctx.userMap[sc.userId];
      const name = u?.displayName || sc.userId;
      const bMap = {};
      (sc.bonuses || []).forEach(b => { bMap[b.id] = b; });

      rows.push([
        `R${String(race.round).padStart(2, '0')}`,
        race.name,
        SESSION_FULL_LABELS[session] || session,
        sc.userId === ADMIN_UID ? `${name} [Admin]` : name,
        sc.userId,
        sc.totalPoints,
        sc.accuracyPoints,
        sc.bonusPoints,
        sc.diffBuckets?.d0 ?? 0,
        sc.diffBuckets?.d1 ?? 0,
        sc.diffBuckets?.d2 ?? 0,
        sc.diffBuckets?.d3 ?? 0,
        sc.diffBuckets?.d4 ?? 0,
        sc.diffBuckets?.d5 ?? 0,
        sc.diffBuckets?.miss ?? 0,
        ...BONUS_CONDITIONS.map(b => (bMap[b.id]?.earned ? `YES (+${bMap[b.id].points})` : 'No')),
        pred?.lockedAt ? formatExportTimestamp(pred.lockedAt) : 'Not locked',
        formatExportTimestamp(sc.calculatedAt)
      ]);
    }
  }

  return rows;
}

/**
 * Sheet 5: Driver & Team Stats + Substitutions History
 */
function buildDriverAndTeamStatsSheet(ctx) {
  const { races, driverSeasonStats } = ctx;

  const rows = [
    ["FORMULA 1 PREDICTION LEAGUE — TEAMS, ENGINES, DRIVERS & SUBSTITUTIONS"],
    ["Includes live Firestore constructor overrides and all weekend driver replacements"],
    [],
    [`TABLE 1: ${seasonYear} TEAMS & POWER UNITS`],
    ["Team ID", "Team Name", "Engine / Power Unit", "Brand Color", "Base Drivers"]
  ];

  for (const baseTeam of TEAMS_2026) {
    const liveTeam = getTeamById(baseTeam.id) || baseTeam;
    const teamDrivers = seasonDrivers.filter(d => d.team === baseTeam.id).map(d => `${d.code} (#${d.number} ${d.name})`).join(' · ');
    rows.push([liveTeam.id, liveTeam.name, liveTeam.engine, liveTeam.color, teamDrivers]);
  }

  rows.push([]);
  rows.push(["TABLE 2: DRIVERS SEASON CLASSIFICATION & FANTASY STATS"]);
  rows.push([
    "Driver ID",
    "Car No.",
    "Code",
    "Base Driver Name",
    "Team",
    "Engine",
    "Nationality",
    "Official Starts",
    "Official P1 Finishes",
    "Official Podiums (Top 3)",
    "Official Top 5s",
    "Avg Official Finish Pos",
    "Times Predicted (All Players)",
    "Times Predicted P1",
    "Avg Predicted Pos",
    "Total Fantasy Accuracy Pts Generated"
  ]);

  const sortedDrivers = [...seasonDrivers].sort((a, b) => {
    const stA = driverSeasonStats[a.id]?.totalFantasyPts || 0;
    const stB = driverSeasonStats[b.id]?.totalFantasyPts || 0;
    return stB - stA;
  });

  for (const d of sortedDrivers) {
    const liveTeam = getTeamById(d.team);
    const st = driverSeasonStats[d.id] || {};
    const avgOff = st.officialStarts > 0 ? Number((st.officialPosSum / st.officialStarts).toFixed(2)) : '-';
    const avgPred = st.predictedCount > 0 ? Number((st.predictedPosSum / st.predictedCount).toFixed(2)) : '-';

    rows.push([
      d.id,
      d.number,
      d.code,
      d.name,
      liveTeam?.name || d.team,
      liveTeam?.engine || '-',
      d.nationality,
      st.officialStarts || 0,
      st.officialWins || 0,
      st.officialPodiums || 0,
      st.officialTop5 || 0,
      avgOff,
      st.predictedCount || 0,
      st.predictedP1Count || 0,
      avgPred,
      st.totalFantasyPts || 0
    ]);
  }

  rows.push([]);
  rows.push(["TABLE 3: DRIVER SUBSTITUTIONS / REPLACEMENTS LOG (WEEKEND BY WEEKEND)"]);
  rows.push(["Round", "Race ID", "Grand Prix", "Original Driver ID", "Original Driver", "Substitute Name", "Sub Code", "Sub Number", "Sub Nationality", "Scope", "Notes"]);

  let subCount = 0;
  for (const r of races) {
    const reps = getRaceReplacements(r);
    for (const rep of reps) {
      subCount++;
      rows.push([
        `R${String(r.round).padStart(2, '0')}`,
        r.id,
        r.name,
        rep.driverId,
        rep.originalDriver ? `${rep.originalDriver.code} - ${rep.originalDriver.name}` : rep.driverId,
        rep.replacement.name || '-',
        rep.replacement.code || '-',
        rep.replacement.number ?? '-',
        rep.replacement.nationality || '-',
        rep.replacement.scope || 'weekend',
        rep.replacement.notes || '-'
      ]);
    }
  }
  if (subCount === 0) {
    rows.push(["-", "-", `No driver substitutions were recorded during the ${seasonYear} season.`, "", "", "", "", "", "", "", ""]);
  }

  return rows;
}

/**
 * Weekend Sheet Builder (One Comprehensive Sheet per Race Weekend R01..R22)
 * Contains:
 * 1. Weekend Metadata, Session Locks, Voided Sessions & Active Driver Substitutions
 * 2. Weekend Aggregated Player Standings & Season Standings After Weekend
 * 3. Every Session in the Weekend:
 *    - Session Header & Lock/Result Timestamps
 *    - Official Classification Table (P1..P22 with Driver, Team, Engine, Sub badge)
 *    - Session Player Scores, Diff Tiers & All 6 Bonus Flags
 *    - Complete P1..P22 Grid Comparison Table (Official vs Every Player's Pick, Pred Pos, Actual Pos, Diff, Pts)
 */
function buildWeekendDetailSheet(race, ctx) {
  setRaceDriverContext(race);
  try {
    const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
    const { players, resultsMap, predsBySession, resolvedScores, weekendSummaries, progressionByRace, sessionWinners, userMap } = ctx;

    const reps = getRaceReplacements(race);
    const snap = progressionByRace[race.id] || [];

    const rows = [
      [`ROUND ${String(race.round).padStart(2, '0')} — ${(race.name || '').toUpperCase()} (${(race.country || '').toUpperCase()})`],
      [`Race ID: ${race.id} | Circuit: ${race.circuit || 'N/A'} | Dates: ${race.startDate || '-'} | Race Date ISO: ${race.raceDate || '-'}`],
      [`Weekend Type: ${(race.weekendType || 'standard').toUpperCase()} | Status: ${(race.status || 'upcoming').toUpperCase()} | Active Driver Substitutions: ${reps.length}`],
      []
    ];

    // Section A: Session Locks & Configuration
    rows.push(["A. WEEKEND SESSIONS & LOCK CONFIGURATION"]);
    rows.push(["Session Key", "Session Name", "Effective Status", "Explicit sessionLocks Value", "Voided / Cancelled", "Official Result Confirmed At", "Predictions Submitted (Locked / Draft)"]);
    for (const s of sessions) {
      const resDoc = resultsMap[`${race.id}_${s}`];
      const preds = (predsBySession[`${race.id}_${s}`] || []).filter(p => Array.isArray(p.order) && p.order.length > 0);
      const lockedCount = preds.filter(p => Boolean(p.lockedAt)).length;
      const isVoided = race.cancelledSessions?.[s] === true;
      const explicitLock = race.sessionLocks?.[s];
      const effectiveStatus = isVoided
        ? 'VOIDED / CANCELLED'
        : resDoc?.order?.length
          ? (isSessionUnlockedByAdmin(race, s) ? 'RESULTS CONFIRMED (UNLOCKED BY ADMIN)' : 'OFFICIAL RESULTS CONFIRMED')
          : isSessionUnlockedByAdmin(race, s)
            ? 'UNLOCKED BY ADMIN'
            : isSessionLocked(race, s)
              ? 'LOCKED'
              : 'OPEN FOR PREDICTIONS';

      rows.push([
        s,
        SESSION_FULL_LABELS[s] || s,
        effectiveStatus,
        explicitLock === undefined ? 'Default (by race status)' : String(explicitLock),
        isVoided ? 'YES' : 'No',
        resDoc?.calculatedAt ? formatExportTimestamp(resDoc.calculatedAt) : 'Pending',
        `${preds.length} total (${lockedCount} locked / ${preds.length - lockedCount} draft)`
      ]);
    }

    // Active substitutions table if any
    if (reps.length > 0) {
      rows.push([]);
      rows.push(["A2. DRIVER REPLACEMENTS ACTIVE FOR THIS WEEKEND"]);
      rows.push(["Original Driver", "Substitute Driver", "Sub Code", "Sub Number", "Team", "Nationality", "Scope", "Notes"]);
      for (const rep of reps) {
        rows.push([
          rep.originalDriver ? `${rep.originalDriver.code} - ${rep.originalDriver.name}` : rep.driverId,
          rep.replacement.name || '-',
          rep.replacement.code || '-',
          rep.replacement.number ?? '-',
          rep.team?.name || '-',
          rep.replacement.nationality || '-',
          rep.replacement.scope || 'weekend',
          rep.replacement.notes || '-'
        ]);
      }
    }

    // Section B: Weekend Leaderboard Summary
    rows.push([]);
    rows.push([`B. ROUND ${String(race.round).padStart(2, '0')} WEEKEND PLAYER STANDINGS (AGGREGATED ACROSS ALL SESSIONS)`]);
    rows.push([
      "Weekend Rank",
      "Player Name",
      "Email",
      ...sessions.map(s => `${SESSION_LABELS[s] || s} Pts`),
      "Weekend Accuracy Pts",
      "Weekend Bonus Pts",
      "TOTAL WEEKEND PTS",
      "Session Wins (Wkd)",
      "Exact Hits (Diff 0)",
      "Preds Submitted",
      "Preds Locked",
      "Cumulative Season Pts (After Wkd)",
      "Championship Rank (After Wkd)"
    ]);

    const sortedWeekendPlayers = [...players].sort((a, b) => {
      const wsA = weekendSummaries[race.id]?.[a.userId]?.totalPts || 0;
      const wsB = weekendSummaries[race.id]?.[b.userId]?.totalPts || 0;
      if (wsB !== wsA) return wsB - wsA;
      return b.totalPoints - a.totalPoints;
    });

    sortedWeekendPlayers.forEach((p, idx) => {
      const ws = weekendSummaries[race.id]?.[p.userId] || {};
      const prog = snap.find(s => s.userId === p.userId);
      rows.push([
        idx + 1,
        p.displayName,
        p.email || '-',
        ...sessions.map(s => (ws.sessionPts?.[s] !== undefined ? ws.sessionPts[s] : '-')),
        ws.accPts || 0,
        ws.bonusPts || 0,
        ws.totalPts || 0,
        ws.sessionWins || 0,
        ws.exactHits || 0,
        `${ws.predsSubmitted || 0}/${sessions.length}`,
        `${ws.predsLocked || 0}/${sessions.length}`,
        prog ? prog.cumPts : 0,
        prog ? `#${prog.rank}` : '-'
      ]);
    });

    // Section C: Detailed Breakdown for EVERY Session in This Weekend
    for (const s of sessions) {
      const key = `${race.id}_${s}`;
      const resDoc = resultsMap[key] || null;
      const officialOrder = Array.isArray(resDoc?.order) && resDoc.order.length > 0 ? resDoc.order : null;
      const sessionPreds = [...(predsBySession[key] || [])].filter(p => Array.isArray(p.order) && p.order.length > 0);
      const isVoided = race.cancelledSessions?.[s] === true;

      // Sort session predictions by score desc if official results exist, else alphabetically
      sessionPreds.sort((a, b) => {
        if (officialOrder) {
          const sa = resolvedScores[`${a.userId}_${race.id}_${s}`]?.totalPoints ?? -1;
          const sb = resolvedScores[`${b.userId}_${race.id}_${s}`]?.totalPoints ?? -1;
          if (sb !== sa) return sb - sa;
        }
        const na = (userMap[a.userId]?.displayName || '').toLowerCase();
        const nb = (userMap[b.userId]?.displayName || '').toLowerCase();
        return na.localeCompare(nb);
      });

      rows.push([]);
      rows.push([]);
      rows.push([
        `====================================================================`,
      ]);
      rows.push([
        `SESSION: ${(SESSION_FULL_LABELS[s] || s).toUpperCase()} (${SESSION_LABELS[s] || s}) — ${race.name}`,
        `Voided: ${isVoided ? 'YES' : 'No'}`,
        `Official Confirmed: ${officialOrder ? formatExportTimestamp(resDoc?.calculatedAt) : 'Pending'}`,
        `Predictions: ${sessionPreds.length}`
      ]);
      rows.push([
        `====================================================================`,
      ]);

      if (!officialOrder && sessionPreds.length === 0) {
        rows.push([isVoided ? "This session was VOIDED / CANCELLED — no predictions or official classification recorded." : "No official classification or player predictions recorded for this session."]);
        continue;
      }

      // C1. Official Classification (Full Team + Engine + Nationality + Sub metadata)
      if (officialOrder) {
        rows.push([`${SESSION_LABELS[s] || s} — OFFICIAL CLASSIFICATION (P1–P${officialOrder.length})`]);
        rows.push(["Pos", "No.", "Code", "Driver Name", "Team", "Engine / Power Unit", "Nationality", "Substitution Info"]);
        officialOrder.forEach((driverId, idx) => {
          const d = getDriver(driverId, race);
          const team = d ? getTeamById(d.team) : null;
          rows.push([
            `P${idx + 1}`,
            d?.number ? `#${d.number}` : '-',
            d?.code || driverId,
            d?.name || driverId,
            team?.name || '-',
            team?.engine || '-',
            d?.nationality || '-',
            d?.isReplacement ? `Sub for ${d.originalName || d.originalDriverId} (${d.replacementScope || 'weekend'})` : '-'
          ]);
        });
        rows.push([]);
      }

      // C2. Session Player Score & Bonus Summary Table
      if (sessionPreds.length > 0) {
        const sw = sessionWinners[key];
        rows.push([`${SESSION_LABELS[s] || s} — PLAYER SUBMISSION, SCORE & BONUS SUMMARY`]);
        rows.push([
          "Rank",
          "Player Name",
          "Email",
          "Pred Status",
          "Locked At",
          "Updated At",
          "Winner?",
          "Total Pts",
          "Accuracy Pts",
          "Bonus Pts",
          "Exact (0)",
          "Off 1",
          "Off 2",
          "Off 3",
          "Off 4",
          "Off 5",
          "Miss (>5)",
          ...BONUS_CONDITIONS.map(b => b.label),
          "Calculated At"
        ]);

        sessionPreds.forEach((pred, idx) => {
          const u = userMap[pred.userId];
          const displayName = pred.userId === ADMIN_UID ? `${u?.displayName || 'Admin'} [Admin]` : (u?.displayName || 'Player');
          const sc = resolvedScores[`${pred.userId}_${race.id}_${s}`];
          const bMap = {};
          (sc?.bonuses || []).forEach(b => { bMap[b.id] = b; });

          rows.push([
            officialOrder ? idx + 1 : '-',
            displayName,
            u?.email || '-',
            pred.lockedAt ? 'Locked' : 'Draft / Open',
            pred.lockedAt ? formatExportTimestamp(pred.lockedAt) : 'Not locked',
            formatExportTimestamp(pred.updatedAt),
            sw?.winners.has(pred.userId) ? 'WINNER' : '-',
            sc ? sc.totalPoints : 0,
            sc ? sc.accuracyPoints : 0,
            sc ? sc.bonusPoints : 0,
            sc?.diffBuckets?.d0 ?? '-',
            sc?.diffBuckets?.d1 ?? '-',
            sc?.diffBuckets?.d2 ?? '-',
            sc?.diffBuckets?.d3 ?? '-',
            sc?.diffBuckets?.d4 ?? '-',
            sc?.diffBuckets?.d5 ?? '-',
            sc?.diffBuckets?.miss ?? '-',
            ...BONUS_CONDITIONS.map(b => (officialOrder ? (bMap[b.id]?.earned ? `YES (+${bMap[b.id].points})` : 'No') : '-')),
            sc?.calculatedAt ? formatExportTimestamp(sc.calculatedAt) : '-'
          ]);
        });
        rows.push([]);

        // C3. Complete P1–P22 Grid Comparison & Per-Driver Score Breakdown Table
        rows.push([`${SESSION_LABELS[s] || s} — COMPLETE P1–P22 GRID BREAKDOWN (EVERY PICK, ACTUAL POS, DIFF & POINTS)`]);
        const gridHeaders = ["Pos", "Official Classification"];
        sessionPreds.forEach(pred => {
          const u = userMap[pred.userId];
          const name = pred.userId === ADMIN_UID ? `${u?.displayName || 'Admin'} [Admin]` : (u?.displayName || 'Player');
          gridHeaders.push(`${name} (Pick)`, `${name} (Actual Pos)`, `${name} (Diff)`, `${name} (Pts)`);
        });
        rows.push(gridHeaders);

        let maxPos = officialOrder ? officialOrder.length : 22;
        sessionPreds.forEach(p => {
          if (p.order && p.order.length > maxPos) maxPos = p.order.length;
        });
        maxPos = Math.max(maxPos, 22);

        for (let i = 0; i < maxPos; i++) {
          const pos = `P${i + 1}`;
          const offDriverId = officialOrder?.[i];
          const offTeam = offDriverId ? getTeamById(getDriver(offDriverId, race)?.team)?.name : '';
          const offLabel = offDriverId
            ? `${formatDriverCompact(offDriverId, race)}${offTeam ? ` (${offTeam})` : ''}`
            : (officialOrder ? '-' : 'Pending Official Result');

          const gridRow = [pos, offLabel];

          sessionPreds.forEach(pred => {
            const predDriverId = pred.order?.[i] || null;
            const pickLabel = predDriverId ? formatDriverCompact(predDriverId, race) : '-';
            const sc = resolvedScores[`${pred.userId}_${race.id}_${s}`];
            const ds = sc?.driverScores?.find(d => d.driverId === predDriverId);
            const actualPos = ds ? `P${ds.actualPos}` : (officialOrder && predDriverId ? `P${officialOrder.indexOf(predDriverId) + 1}` : '-');
            const diffStr = ds ? (ds.diff === 0 ? 'Exact (0)' : ds.diff) : '-';
            const pts = ds ? ds.points : 0;
            gridRow.push(pickLabel, actualPos, diffStr, pts);
          });

          rows.push(gridRow);
        }

        // Totals footer under the P1-P22 grid table
        if (officialOrder) {
          const accRow = ["", "Accuracy Points Subtotal"];
          const bonRow = ["", "Bonus Points Subtotal"];
          const totRow = ["", "TOTAL SESSION POINTS"];
          const rnkRow = ["", "Session Rank"];
          const bonusRows = BONUS_CONDITIONS.map(b => ["", `  ↳ ${b.label} (+${b.points})`]);

          sessionPreds.forEach((pred, idx) => {
            const sc = resolvedScores[`${pred.userId}_${race.id}_${s}`];
            accRow.push("", "", "", sc ? sc.accuracyPoints : 0);
            bonRow.push("", "", "", sc ? sc.bonusPoints : 0);
            totRow.push("", "", "", sc ? sc.totalPoints : 0);
            rnkRow.push("", "", "", `#${idx + 1}`);
            BONUS_CONDITIONS.forEach((b, bIdx) => {
              const found = sc?.bonuses?.find(x => x.id === b.id);
              bonusRows[bIdx].push("", "", "", found?.earned ? found.points : 0);
            });
          });

          rows.push([], accRow, bonRow, ...bonusRows, totRow, rnkRow);
        }
      }
    }

    return rows;
  } finally {
    clearRaceDriverContext();
  }
}

/**
 * Sheet N-1: Raw Predictions Audit Log (Every prediction document across the entire season)
 */
function buildRawPredictionsSheet(ctx) {
  const { races, predsBySession, resolvedScores, userMap } = ctx;

  const posHeaders = Array.from({ length: 22 }, (_, i) => `P${i + 1}`);
  const rows = [
    ["FORMULA 1 PREDICTION LEAGUE — COMPLETE RAW PREDICTIONS ARCHIVE"],
    ["Every prediction submitted across all rounds and sessions with timestamps and exact P1–P22 driver order"],
    [],
    [
      "Prediction ID",
      "Round",
      "Grand Prix",
      "Session",
      "Player Name",
      "User UID",
      "Email",
      "Status",
      "Locked At",
      "Updated At",
      "Total Pts",
      "Accuracy Pts",
      "Bonus Pts",
      ...posHeaders
    ]
  ];

  for (const race of races) {
    setRaceDriverContext(race);
    const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
    for (const s of sessions) {
      const preds = predsBySession[`${race.id}_${s}`] || [];
      for (const pred of preds) {
        const u = userMap[pred.userId];
        const sc = resolvedScores[`${pred.userId}_${race.id}_${s}`];
        const name = pred.userId === ADMIN_UID ? `${u?.displayName || 'Admin'} [Admin]` : (u?.displayName || 'Player');
        const picks = Array.from({ length: 22 }, (_, i) => formatDriverCompact(pred.order?.[i], race));

        rows.push([
          pred.id || `${pred.userId}_${race.id}_${s}`,
          `R${String(race.round).padStart(2, '0')}`,
          race.name,
          SESSION_FULL_LABELS[s] || s,
          name,
          pred.userId,
          u?.email || '-',
          pred.lockedAt ? 'Locked' : 'Draft / Open',
          pred.lockedAt ? formatExportTimestamp(pred.lockedAt) : 'Not locked',
          formatExportTimestamp(pred.updatedAt),
          sc ? sc.totalPoints : '-',
          sc ? sc.accuracyPoints : '-',
          sc ? sc.bonusPoints : '-',
          ...picks
        ]);
      }
    }
  }
  clearRaceDriverContext();

  return rows;
}

/**
 * Sheet N: Paddock Chat Log (All chat messages stored in Firestore)
 */
function buildChatLogSheet(ctx) {
  const { messages } = ctx;
  const rows = [
    ["FORMULA 1 PREDICTION LEAGUE — PADDOCK CHAT ARCHIVE"],
    [`Total Messages: ${messages.length}`],
    [],
    ["#", "Timestamp", "Sender Name", "Sender UID", "Message"]
  ];

  if (messages.length === 0) {
    rows.push(["-", "-", "-", "-", "No Paddock chat messages recorded."]);
  } else {
    messages.forEach((m, idx) => {
      rows.push([
        idx + 1,
        formatExportTimestamp(m.timestamp || m.createdAt),
        m.senderName || '-',
        m.senderId || '-',
        m.text || ''
      ]);
    });
  }
  return rows;
}

/**
 * Build the full SheetJS workbook for the entire 2026 season (pure builder, returns { workbook, filename, context }).
 */
export function buildCompleteSeasonWorkbook(rawData) {
  const ctx = buildSeasonArchiveContext(rawData);
  const workbook = window.XLSX.utils.book_new();
  const usedNames = new Set();

  // Pre-compute weekend tab names so Season Overview can reference exact tab names
  const weekendTabNames = {};
  const previewUsed = new Set([
    'season overview',
    'weekend points matrix',
    'player progression',
    'all bonuses & stats',
    'driver & team stats',
    'raw predictions log',
    'paddock chat log'
  ]);
  for (const race of ctx.races) {
    weekendTabNames[race.id] = sanitizeSheetName(getWeekendSheetTitle(race), previewUsed);
  }

  // 1-5: Master Season Summary & Analytical Sheets
  appendSheet(workbook, usedNames, 'Season Overview', buildSeasonOverviewSheet(ctx, weekendTabNames));
  appendSheet(workbook, usedNames, 'Weekend Points Matrix', buildWeekendPointsMatrixSheet(ctx));
  appendSheet(workbook, usedNames, 'Player Progression', buildPlayerProgressionSheet(ctx));
  appendSheet(workbook, usedNames, 'All Bonuses & Stats', buildBonusesAndStatsSheet(ctx));
  appendSheet(workbook, usedNames, 'Driver & Team Stats', buildDriverAndTeamStatsSheet(ctx));

  // 6+: Weekend-by-Weekend Complete Detail Sheets (one dedicated tab per race weekend)
  for (const race of ctx.races) {
    const weekendRows = buildWeekendDetailSheet(race, ctx);
    appendSheet(workbook, usedNames, getWeekendSheetTitle(race), weekendRows);
  }

  // Final Audit Sheets
  appendSheet(workbook, usedNames, 'Raw Predictions Log', buildRawPredictionsSheet(ctx));
  appendSheet(workbook, usedNames, 'Paddock Chat Log', buildChatLogSheet(ctx));

  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `F1_Predict_${seasonYear}_Complete_Season_Archive_${dateStamp}.xlsx`;

  return { workbook, filename, context: ctx };
}

/**
 * One-click Admin-only Complete Season Excel Export.
 * Fetches every Firestore collection in parallel, builds the complete weekend-wise master workbook, and downloads it.
 */
export async function exportCompleteSeasonToExcel() {
  if (!isAdmin()) {
    showToast('Access denied: Complete season export is available to Admin only.', 'error');
    return;
  }

  try {
    await ensureXLSXLoaded();
  } catch (err) {
    console.error('[Season Export] SheetJS loading error:', err);
    showToast('Excel export library failed to load. Check your internet connection.', 'error');
    return;
  }

  showToast(`Compiling Complete ${seasonYear} Season Archive (all weekends & stats)...`, 'info', 4000);

  try {
    const [
      races,
      users,
      predictions,
      results,
      scores,
      teams,
      messages
    ] = await Promise.all([
      getAllDocuments('races'),
      getAllDocuments('users'),
      getAllDocuments('predictions'),
      getAllDocuments('results'),
      getAllDocuments('scores'),
      getAllDocuments('teams').catch(() => []),
      getAllDocuments('messages').catch(() => [])
    ]);

    const { workbook, filename } = buildCompleteSeasonWorkbook({
      races,
      users,
      predictions,
      results,
      scores,
      teams,
      messages
    });

    window.XLSX.writeFile(workbook, filename);
    showToast(`Exported Complete Season Excel "${filename}" (${workbook.SheetNames.length} sheets)!`, 'success', 5000);
  } catch (err) {
    console.error('[Season Export] Failed to export complete season:', err);
    showToast(`Complete season export failed: ${err.message || 'Unknown error'}`, 'error');
  } finally {
    clearRaceDriverContext();
  }
}
