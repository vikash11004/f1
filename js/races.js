import { seasonYear } from './season.js';
import { escapeHTML, icon, pageHeading, renderFlag } from './design.js';
// ============================================
// F1 PREDICTION LEAGUE — RACES
// Race list · Side panel · CRUD · Status
// ============================================

import {
  auth,
  isAdmin,
  getAllDocuments,
  setDocument,
  updateDocument,
  deleteDocument,
  getDocument,
  serverTimestamp
} from './firebase.js';
import { SESSION_KEYS, SESSION_LABELS, SESSION_FULL_LABELS, isSessionLocked, isSessionUnlockedByAdmin, seasonSeedRecords, seedData } from './seed.js';
import { createTelemetrySVG, renderEmptyStateSVG, getRaceReplacements, getDriver } from './drivers.js';
import { openDriverReplacementModal, openRestoreDriverModal } from './driver-replacement.js';
import {
  navigateTo,
  showToast,
  showModal,
  openSidePanel,
  closeSidePanel,
  rowSkeletonHTML,
  formatRound
} from './ui.js';
import { openAdminExportModal, exportSessionToExcel, exportCompleteSeasonToExcel } from './export.js?v=1.1.3';

// Global cache for races to support event delegation across the app
let _cachedRaces = [];
let calendarFilter = 'all';

// Global event delegation for ALL race cards across the app (dashboard and races page)
document.body.addEventListener('click', async (e) => {
  const row = e.target.closest('.card-interactive[data-race-id]');
  // Make sure we didn't click inside a button (like toggle options or close buttons)
  if (!row || e.target.closest('button') || e.target.closest('a')) return;
  
  const raceId = row.dataset.raceId;
  let race = _cachedRaces.find(r => r.id === raceId);
  
  // If not in cache (e.g., clicked from Dashboard before Races page loaded), fetch it
  if (!race) {
    try {
      race = await getDocument('races', raceId);
      if (race) _cachedRaces.push(race);
    } catch (err) {
      console.error('[Races] Error fetching race for panel:', err);
    }
  }
  
  if (race) openRacePanel(race);
});

document.body.addEventListener('keydown', (event) => {
  const row = event.target.closest('.race-calendar-row');
  if (row && event.target === row && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    row.click();
  }
});

/**
 * Render the Race Management page
 */
async function renderRaces(targetRaceId) {
  const page = document.getElementById('races-page');
  if (!page) return;

  page.innerHTML = `
    ${pageHeading('THE SEASON / RACE CALENDAR', 'Around the world. All in.', 'One season. Every circuit. A new chance to get it right.', '<span class="season-label">2027 WORLD CHAMPIONSHIP</span>')}
    <div class="calendar-toolbar">
      <div class="calendar-filters" role="group" aria-label="Filter races">
        ${[['all', 'All races'], ['upcoming', 'Upcoming'], ['active', 'Open now'], ['completed', 'Completed']].map(([value, label]) => `<button class="filter-btn ${calendarFilter === value ? 'active' : ''}" data-filter="${value}" aria-pressed="${calendarFilter === value}">${label}</button>`).join('')}
      </div>
      <div style="display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap;">
        <span class="calendar-count" id="calendar-count"></span>
        ${isAdmin() ? `
          <button class="btn btn-sm btn-primary" id="btn-admin-export-season-calendar" style="padding: 4px 12px; font-size: var(--text-xs); display: inline-flex; align-items: center; gap: 6px;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="7 10 12 15 17 10"></polyline>
              <line x1="12" y1="15" x2="12" y2="3"></line>
            </svg>
            Export Complete Season (.xlsx)
          </button>
        ` : ''}
        <button class="btn btn-sm btn-secondary" id="btn-admin-export-calendar" style="padding: 4px 12px; font-size: var(--text-xs); display: inline-flex; align-items: center; gap: 6px;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="12" y1="18" x2="12" y2="12"></line>
            <line x1="9" y1="15" x2="12" y2="18"></line>
            <line x1="15" y1="15" x2="12" y2="18"></line>
          </svg>
          Export Session Excel
        </button>
      </div>
    </div>
    <div class="race-list" id="race-list">
      ${rowSkeletonHTML(22)}
    </div>
    ${isAdmin() ? `
      <div class="fab" style="display: flex; flex-direction: column; gap: var(--space-2); align-items: flex-end;">
        <button class="btn btn-primary btn-sm" id="btn-fab-export-season" style="box-shadow: var(--shadow-md); display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px;">
          ⬇ Complete Season (.xlsx)
        </button>
        <button class="btn btn-secondary btn-sm" id="btn-fab-export-session" style="box-shadow: var(--shadow-md); display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="12" y1="18" x2="12" y2="12"></line>
            <line x1="9" y1="15" x2="12" y2="18"></line>
            <line x1="15" y1="15" x2="12" y2="18"></line>
          </svg>
          Export Session
        </button>
        <button class="btn btn-primary btn-lg" id="btn-new-race" aria-label="Add new race">
          + New Race
        </button>
      </div>
    ` : ''}
  `;

  try {
    let readError;
    const races = await getAllDocuments('races').catch(error => {
      if (seasonYear !== 2027) throw error;
      readError = error;
      return [];
    });
    const scheduleOnly = seasonYear === 2027 && races.length === 0;
    _cachedRaces = scheduleOnly
      ? seasonSeedRecords().races.map(race => ({ ...race, scheduleOnly: true }))
      : races.slice().sort((a, b) => a.round - b.round);
    if (scheduleOnly) {
      const notice = document.createElement('p');
      notice.className = 'text-body-sm text-muted';
      notice.textContent = readError
        ? 'Showing the published calendar. Live race status is temporarily unavailable.'
        : 'Showing the published calendar. Predictions will open when a race weekend is activated.';
      page.querySelector('#race-list').before(notice);
      page.querySelectorAll('button[id*="export"]').forEach(button => button.remove());
      if (isAdmin() && !readError) {
        const button = document.createElement('button');
        button.className = 'btn btn-sm btn-primary';
        button.textContent = 'Initialize 2027 season';
        page.querySelector('#calendar-count').after(button);
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await seedData();
            await renderRaces(targetRaceId);
          } catch (error) {
            button.disabled = false;
            showToast('Season setup failed: ' + error.message, 'error');
          }
        });
      }
    }
    applyCalendarFilter();

    if (targetRaceId) {
      const targetRace = _cachedRaces.find(r => r.id === targetRaceId);
      if (targetRace) {
        openRacePanel(targetRace);
        const row = document.getElementById(`race-row-${targetRaceId}`);
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
    page.querySelectorAll('[data-filter]').forEach(button => {
      button.addEventListener('click', () => {
        calendarFilter = button.dataset.filter;
        page.querySelectorAll('[data-filter]').forEach(item => {
          item.classList.toggle('active', item === button);
          item.setAttribute('aria-pressed', String(item === button));
        });
        applyCalendarFilter();
      });
    });

    // FAB click handler
    document.getElementById('btn-new-race')?.addEventListener('click', () => {
      openNewRacePanel();
    });

    // Admin export handlers
    document.getElementById('btn-admin-export-season-calendar')?.addEventListener('click', () => {
      exportCompleteSeasonToExcel();
    });
    document.getElementById('btn-fab-export-season')?.addEventListener('click', () => {
      exportCompleteSeasonToExcel();
    });
    document.getElementById('btn-admin-export-calendar')?.addEventListener('click', () => {
      openAdminExportModal();
    });
    document.getElementById('btn-fab-export-session')?.addEventListener('click', () => {
      openAdminExportModal();
    });

  } catch (error) {
    console.error('[Races] Error:', error);
    document.getElementById('race-list').innerHTML = `
      <div class="empty-state">
        ${renderEmptyStateSVG()}
        <h3 class="empty-state-title">Failed to load races</h3>
        <p class="empty-state-text">${error.message}</p>
      </div>
    `;
  }
}

function applyCalendarFilter() {
  const races = calendarFilter === 'all' ? _cachedRaces : _cachedRaces.filter(race => race.status === calendarFilter);
  renderRaceList(races);
  const count = document.getElementById('calendar-count');
  if (count) count.textContent = `${String(races.length).padStart(2, '0')} RACE${races.length === 1 ? '' : 'S'} / ${seasonYear}`;
}

/**
 * Render the race list rows
 * @param {Array} races 
 */
function renderRaceList(races) {
  const container = document.getElementById('race-list');
  if (!container) return;

  if (races.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        ${renderEmptyStateSVG()}
        <h3 class="empty-state-title">A clear stretch of track.</h3>
        <p class="empty-state-text">No races in this view yet. Check another filter or come back soon.</p>
      </div>
    `;
    return;
  }

  const admin = isAdmin();
  container.innerHTML = races.map((race, i) => {
    const sprintBadge = race.weekendType === 'sprint'
      ? `<span class="badge badge-sprint">SPRINT</span>`
      : `<span class="badge badge-standard">STANDARD</span>`;

    const statusBadge = race.scheduleOnly ? '' : getStatusBadge(race.status);

    const subCount = race.driverReplacements ? Object.keys(race.driverReplacements).length : 0;
    const subBadge = subCount > 0
      ? `<span class="badge" style="background: var(--sprint-amber, #e5a93c); color: #111; font-weight: 700; font-size: 10px;" title="${subCount} Driver Substitution${subCount > 1 ? 's' : ''}">SUB${subCount > 1 ? ` (${subCount})` : ''}</span>`
      : '';

    let adminActionBtn = '';
    if (admin && !race.scheduleOnly) {
      if (race.status === 'upcoming') {
        adminActionBtn = `<button class="btn btn-sm btn-primary btn-quick-status" data-race-id="${race.id}" data-next-status="active" style="padding: 4px 10px; font-size: var(--text-xs);">Activate Predictions</button>`;
      } else if (race.status === 'active') {
        adminActionBtn = `<button class="btn btn-sm btn-secondary btn-quick-status" data-race-id="${race.id}" data-next-status="locked" style="padding: 4px 10px; font-size: var(--text-xs);">Lock Predictions</button>`;
      } else if (race.status === 'locked') {
        adminActionBtn = `<button class="btn btn-sm btn-secondary btn-quick-results" data-race-id="${race.id}" style="padding: 4px 10px; font-size: var(--text-xs);">Enter Results</button>`;
      } else if (race.status === 'completed') {
        adminActionBtn = `
          <button class="btn btn-sm btn-secondary btn-quick-results" data-race-id="${race.id}" style="padding: 4px 10px; font-size: var(--text-xs); display: inline-flex; align-items: center; gap: 5px;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
              <line x1="4" y1="22" x2="4" y2="15"></line>
            </svg>
            Results
          </button>
          <button class="btn btn-sm btn-ghost btn-quick-edit-results" data-race-id="${race.id}" title="Edit Results" style="padding: 4px 8px; font-size: var(--text-xs); display: inline-flex; align-items: center;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
            </svg>
          </button>
        `;
      }
    } else if (!race.scheduleOnly) {
      const raceSessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
      const hasUnlockedSession = raceSessions.some(s => !isSessionLocked(race, s));

      if (race.status === 'completed') {
        adminActionBtn = `
          <button class="btn btn-sm btn-secondary btn-quick-results" data-race-id="${race.id}" style="padding: 4px 10px; font-size: var(--text-xs); display: inline-flex; align-items: center; gap: 5px;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
              <line x1="4" y1="22" x2="4" y2="15"></line>
            </svg>
            View Results
          </button>
          ${hasUnlockedSession ? `
            <button class="btn btn-sm btn-primary btn-quick-predict" data-race-id="${race.id}" style="padding: 4px 10px; font-size: var(--text-xs); margin-left: 4px;">Predict →</button>
          ` : ''}
        `;
      } else if (race.status === 'active' || hasUnlockedSession) {
        adminActionBtn = `<button class="btn btn-sm btn-primary btn-quick-predict" data-race-id="${race.id}" style="padding: 4px 10px; font-size: var(--text-xs);">Predict →</button>`;
      }
    }

    return `
      <div class="card card-interactive race-calendar-row animate-card-enter stagger-${(i % 6) + 1}"
           data-race-id="${escapeHTML(race.id)}" data-status="${escapeHTML(race.status)}" role="button" tabindex="0" aria-label="${escapeHTML(race.name)} — race details" id="race-row-${escapeHTML(race.id)}">
        <div class="race-row-body">
          <span class="race-round"><small>ROUND</small><strong>${String(race.round).padStart(2, '0')}</strong></span>
          ${renderFlag(race.countryFlag, 'race-flag', race.country)}
          <div class="race-row-info"><h3>${escapeHTML(race.name)}</h3><p>${escapeHTML(race.circuit)}${race.startDate ? ' · ' + escapeHTML(race.startDate) : ''}</p></div>
          <div class="race-row-meta">${subBadge}${sprintBadge}${statusBadge}${adminActionBtn}</div>
          ${icon('arrow', 'race-row-arrow')}
        </div>
      </div>`;
  }).join('');
  
  // Quick status transition listener (Admin)
  container.querySelectorAll('.btn-quick-status').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const raceId = btn.dataset.raceId;
      const nextStatus = btn.dataset.nextStatus;
      const race = races.find(r => r.id === raceId);
      if (!race) return;

      const labels = {
        active: 'Activate Predictions',
        locked: 'Lock Predictions',
        completed: 'Mark as Completed'
      };
      const messages = {
        active: 'This will open predictions for all players. Continue?',
        locked: 'This will freeze all predictions. No player can make changes after this. Continue?',
        completed: 'This will finalize the race and update the leaderboard. Continue?'
      };

      showModal({
        title: `${labels[nextStatus]}?`,
        message: messages[nextStatus],
        confirmText: labels[nextStatus],
        danger: nextStatus === 'locked',
        onConfirm: async () => {
          try {
            await updateDocument('races', raceId, { status: nextStatus });
            showToast(`Race status: ${nextStatus.toUpperCase()}`, 'success');
            renderRaces();
          } catch (err) {
            showToast('Failed to update status', 'error');
          }
        }
      });
    });
  });

  // Quick results listener (Admin & Users)
  container.querySelectorAll('.btn-quick-results').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const raceId = btn.dataset.raceId;
      const race = races.find(r => r.id === raceId);
      if (!race) return;
      const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
      const mainSession = sessions[sessions.length - 1];
      navigateTo('results', raceId, mainSession);
    });
  });

  // Quick edit results listener (Admin)
  container.querySelectorAll('.btn-quick-edit-results').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const raceId = btn.dataset.raceId;
      const race = races.find(r => r.id === raceId);
      if (!race) return;
      const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
      navigateTo('results', raceId, sessions[sessions.length - 1]);
    });
  });

  // Quick predict listener (Users)
  container.querySelectorAll('.btn-quick-predict').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const raceId = btn.dataset.raceId;
      const race = races.find(r => r.id === raceId);
      if (!race) return;
      const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
      const firstOpen = sessions.find(s => !isSessionLocked(race, s)) || sessions[0];
      navigateTo('predict', raceId, firstOpen);
    });
  });
}

/**
 * Get status badge HTML
 * @param {string} status 
 * @returns {string}
 */
function getStatusBadge(status) {
  const map = {
    upcoming: { class: 'badge-upcoming', label: 'UPCOMING' },
    active: { class: 'badge-active', label: 'ACTIVE' },
    locked: { class: 'badge-locked', label: 'LOCKED' },
    completed: { class: 'badge-completed', label: 'COMPLETED' }
  };
  const s = map[status] || map.upcoming;
  return `<span class="badge ${s.class}">${s.label}</span>`;
}

/**
 * Open the race detail/edit side panel
 * @param {Object} race 
 */
function openRacePanel(race) {
  const admin = isAdmin();
  const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
  if (race.scheduleOnly) {
    openSidePanel(`
      <div class="side-panel-header">
        <div><h2 class="text-display-sm">${escapeHTML(race.name)}</h2>
        <p class="text-body-sm text-muted">${formatRound(race.round)} · ${escapeHTML(race.circuit)}</p></div>
        <button class="btn btn-icon btn-ghost" id="close-panel" aria-label="Close panel">✕</button>
      </div>
      <div class="side-panel-body">
        <p class="text-body-sm">${renderFlag(race.countryFlag, 'flag-inline', race.country)} ${escapeHTML(race.country)} · ${escapeHTML(race.startDate)}</p>
        <h3 class="text-label">Weekend sessions</h3>
        <ul>${sessions.map(key => `<li>${SESSION_FULL_LABELS[key]}</li>`).join('')}</ul>
      </div>`);
    document.getElementById('close-panel').addEventListener('click', closeSidePanel);
    return;
  }
  const replacementsList = getRaceReplacements(race);
  const hasReplacements = replacementsList.length > 0;

  // Status transitions (forward-only)
  const nextStatus = {
    upcoming: 'active',
    active: 'locked',
    locked: 'completed'
  };
  const nextLabel = {
    upcoming: 'Activate Predictions',
    active: 'Lock All Predictions',
    locked: 'Mark as Completed'
  };

  const html = `
    <div class="side-panel-header">
      <div>
        <h2 class="text-display-sm">${race.name}</h2>
        <p class="text-body-sm text-muted">${formatRound(race.round)} · ${race.circuit}</p>
      </div>
      <button class="btn btn-icon btn-ghost" id="close-panel" aria-label="Close panel">✕</button>
    </div>
    <div class="side-panel-body">
      ${admin ? `<form id="session-times" class="session-times"><h3>Session starts (UTC)</h3>
        ${sessions.map(s => `<label>${SESSION_LABELS[s]}<input class="form-input" type="datetime-local" name="${s}" value="${escapeHTML((race.sessionTimes?.[s] || '').slice(0,16))}"></label>`).join('')}
        <button class="btn btn-secondary">Save session times</button></form>` : ''}
      <div style="margin-bottom: var(--space-6);">
        <span class="text-label">Status</span>
        <div style="margin-top: var(--space-2);">
          ${getStatusBadge(race.status)}
        </div>
      </div>

      <div style="margin-bottom: var(--space-6);">
        <span class="text-label">Details</span>
        <div style="margin-top: var(--space-2); display: flex; flex-direction: column; gap: var(--space-2);">
          <p class="text-body-sm">${renderFlag(race.countryFlag, 'flag-inline', race.country)} ${escapeHTML(race.country)}</p>
          <p class="text-body-sm text-muted">${race.startDate || 'No dates set'}</p>
          <p class="text-body-sm text-muted">Race day: ${race.raceDate || 'TBD'}</p>
        </div>
      </div>

      <div style="margin-bottom: var(--space-6);">
        <span class="text-label">Weekend Type</span>
        <div style="margin-top: var(--space-2);">
          ${race.weekendType === 'sprint' 
            ? '<span class="badge badge-sprint">SPRINT WEEKEND</span>' 
            : '<span class="badge badge-standard">STANDARD</span>'}
        </div>
        ${admin && race.status === 'upcoming' ? `
          <div class="toggle-group" style="margin-top: var(--space-3);">
            <button class="toggle-option ${race.weekendType === 'standard' ? 'active' : ''}" data-type="standard">Standard</button>
            <button class="toggle-option ${race.weekendType === 'sprint' ? 'active' : ''}" data-type="sprint">Sprint</button>
          </div>
        ` : ''}
      </div>

      <div style="margin-bottom: var(--space-6);">
        <span class="text-label">Sessions, Locks & Status</span>
        <div style="margin-top: var(--space-2); display: flex; flex-direction: column; gap: var(--space-2);">
          ${sessions.map(s => {
            const isSessLocked = isSessionLocked(race, s);
            const isSessVoided = race.cancelledSessions && race.cancelledSessions[s] === true;
            return `
              <div style="display: flex; align-items: center; justify-content: space-between; background: var(--glass-bg); padding: 8px 12px; border-radius: var(--radius-sm); border: 1px solid var(--glass-border); gap: 6px;">
                <span class="text-body-sm" style="font-weight: 600;">${SESSION_LABELS[s]}</span>
                <div style="display: flex; gap: 4px; align-items: center;">
                  <button class="btn btn-sm btn-ghost btn-session-view-results" data-session="${s}" title="View ${SESSION_LABELS[s]} Results" style="font-size: var(--text-xs); padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px;">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
                      <line x1="4" y1="22" x2="4" y2="15"></line>
                    </svg>
                    Results
                  </button>
                  <button class="btn btn-sm btn-ghost btn-session-export-excel" data-session="${s}" title="Export ${SESSION_LABELS[s]} to Excel" style="font-size: var(--text-xs); padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px;">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                      <polyline points="14 2 14 8 20 8"></polyline>
                      <line x1="12" y1="18" x2="12" y2="12"></line>
                      <line x1="9" y1="15" x2="12" y2="18"></line>
                      <line x1="15" y1="15" x2="12" y2="18"></line>
                    </svg>
                    Excel
                  </button>
                  ${admin ? `
                    <button class="btn btn-sm ${isSessLocked ? 'btn-danger' : 'btn-ghost'} btn-toggle-session-lock" data-session="${s}" data-locked="${isSessLocked}" style="font-size: var(--text-xs); padding: 4px 8px;">
                      ${isSessLocked ? '🔒 Locked' : '🔓 Unlocked'}
                    </button>
                    <button class="btn btn-sm ${isSessVoided ? 'btn-ghost' : 'btn-secondary'} btn-toggle-session-void" data-session="${s}" data-voided="${isSessVoided}" style="font-size: var(--text-xs); padding: 4px 8px;">
                      ${isSessVoided ? '↩️ Restore' : '🚫 Void'}
                    </button>
                  ` : `
                    ${isSessVoided ? `
                      <span class="badge badge-danger" style="background: #e63946; color: white;">CANCELLED</span>
                    ` : (isSessLocked ? `
                      <span class="badge badge-locked">LOCKED</span>
                    ` : `
                      <span class="badge badge-active" style="background: var(--success); color: white;">OPEN</span>
                      <button class="btn btn-sm btn-primary btn-panel-predict" data-session="${s}" style="font-size: var(--text-xs); padding: 4px 8px;">Predict →</button>
                    `)}
                  `}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div style="margin-bottom: var(--space-6);">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <span class="text-label">Driver Lineup & Substitutions</span>
          ${admin ? `
            <button class="btn btn-sm btn-ghost" id="btn-manage-driver-replacements" style="font-size: var(--text-xs); padding: 2px 8px; color: var(--accent);">
              🔄 ${hasReplacements ? 'Manage Substitutions' : 'Replace Driver'}
            </button>
          ` : ''}
        </div>
        <div style="margin-top: var(--space-2); display: flex; flex-direction: column; gap: var(--space-2);">
          ${hasReplacements ? `
            ${replacementsList.map(item => `
              <div style="background: var(--glass-bg); border: 1px solid var(--glass-border); padding: 8px 12px; border-radius: var(--radius-sm); display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                <div style="min-width: 0;">
                  <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <strong style="color: var(--text-primary); font-size: var(--text-sm);">${escapeHTML(item.replacement.name)}</strong>
                    <span class="badge" style="background: var(--sprint-amber, #e5a93c); color: #111; font-weight: 700; font-size: 9px; padding: 1px 5px;">SUB</span>
                    <span style="font-family: var(--font-data); font-size: var(--text-xs); color: var(--text-muted);">${escapeHTML(item.replacement.code)} #${item.replacement.number}</span>
                    <span class="badge" style="font-size: 9px; padding: 1px 5px;">${item.replacement.scope === 'rest_of_season' ? 'Rest of Season' : (item.replacement.scope === 'all_season' ? 'All Season' : 'Weekend Only')}</span>
                  </div>
                  <p style="font-size: var(--text-xs); color: var(--text-muted); margin: 2px 0 0;">
                    Replaces ${escapeHTML(item.originalDriver?.name || item.driverId)} · ${escapeHTML(item.team?.name || '')}
                    ${item.replacement.notes ? ` · <em>${escapeHTML(item.replacement.notes)}</em>` : ''}
                  </p>
                </div>
                ${admin ? `
                  <div style="display: flex; gap: 4px; flex-shrink: 0;">
                    <button class="btn btn-sm btn-ghost btn-edit-replacement" data-driver-id="${item.driverId}" title="Edit replacement" style="padding: 4px 6px; font-size: 11px;">✏️</button>
                    <button class="btn btn-sm btn-ghost btn-restore-driver" data-driver-id="${item.driverId}" title="Restore original driver" style="padding: 4px 6px; font-size: 11px; color: var(--accent);">↺</button>
                  </div>
                ` : ''}
              </div>
            `).join('')}
            ${admin ? `
              <button class="btn btn-sm btn-secondary" id="btn-add-another-sub-panel" style="margin-top: 4px; width: 100%; display: flex; align-items: center; justify-content: center; gap: 6px; font-size: var(--text-xs); padding: 6px 10px;">
                + Replace Another Driver for this GP (${replacementsList.length} Active)
              </button>
            ` : ''}
          ` : `
            <div style="background: var(--glass-bg); border: 1px dashed var(--glass-border); padding: 8px 12px; border-radius: var(--radius-sm); display: flex; align-items: center; justify-content: space-between;">
              <span class="text-body-sm text-muted">Standard ${seasonYear} driver grid (22 drivers)</span>
              ${admin ? `
                <button class="btn btn-sm btn-ghost" id="btn-quick-add-sub" style="font-size: var(--text-xs); padding: 2px 8px; color: var(--accent);">+ Sub Driver</button>
              ` : ''}
            </div>
          `}
        </div>
      </div>

      <div style="margin-bottom: var(--space-6);">
        <span class="text-label">Actions</span>
        <div style="margin-top: var(--space-3); display: flex; flex-direction: column; gap: var(--space-2);">
          <button class="btn btn-secondary" id="btn-panel-export-excel" style="display: inline-flex; align-items: center; justify-content: center; gap: 6px;">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
              <line x1="12" y1="18" x2="12" y2="12"></line>
              <line x1="9" y1="15" x2="12" y2="18"></line>
              <line x1="15" y1="15" x2="12" y2="18"></line>
            </svg>
            Export Session to Excel...
          </button>
          ${(race.status === 'completed' || race.status === 'locked') ? `
            <button class="btn btn-primary" id="btn-panel-view-results" style="display: inline-flex; align-items: center; justify-content: center; gap: 8px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
                <line x1="4" y1="22" x2="4" y2="15"></line>
              </svg>
              View Results & Scores →
            </button>
          ` : ''}
          ${!admin && (race.status === 'active' || sessions.some(s => !isSessionLocked(race, s))) ? `
            <button class="btn btn-primary" id="btn-make-prediction">
              Make Predictions →
            </button>
          ` : ''}
          ${admin ? `
            ${nextStatus[race.status] ? `
              <button class="btn btn-primary" id="btn-status-transition">
                ${nextLabel[race.status]}
              </button>
            ` : ''}
            ${race.status === 'locked' || race.status === 'active' ? `
              <button class="btn btn-secondary" id="btn-enter-results">
                Enter Results
              </button>
            ` : ''}
            ${race.status === 'completed' ? `
              <button class="btn btn-secondary" id="btn-enter-results">
                ✏️ Edit Results
              </button>
            ` : ''}
          ` : ''}
        </div>
      </div>
    </div>

    ${admin && race.status === 'upcoming' ? `
      <div class="side-panel-footer">
        <button class="btn btn-danger btn-sm" id="btn-delete-race">Delete Race</button>
      </div>
    ` : ''}
  `;

  openSidePanel(html);
  document.querySelector('#session-times')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const times = {};
    for (const key of sessions) {
      const value = form.elements[key].value;
      if (value) times[key] = new Date(value + ':00Z').toISOString();
    }
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await updateDocument('races', race.id, {sessionTimes: times});
      race.sessionTimes = times;
      showToast('Session times saved (UTC)', 'success');
    } catch { showToast('Could not save session times', 'error'); }
    finally { button.disabled = false; }
  });

  // --- Event Listeners ---
  document.getElementById('close-panel')?.addEventListener('click', closeSidePanel);

  // Session lock toggle (Admin)
  document.querySelectorAll('.btn-toggle-session-lock').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const sess = btn.dataset.session;
      const currentlyLocked = isSessionLocked(race, sess);
      const willBeLocked = !currentlyLocked;
      const newLocks = { ...(race.sessionLocks || {}), [sess]: willBeLocked };
      try {
        await updateDocument('races', race.id, { sessionLocks: newLocks });
        race.sessionLocks = newLocks;

        if (willBeLocked) {
          try {
            const resDoc = await getDocument('results', `${race.id}_${sess}`);
            if (resDoc && resDoc.order && resDoc.order.length === 22) {
              showToast(`${SESSION_LABELS[sess]} predictions LOCKED! Recalculating standings...`, 'info');
              const { processResults } = await import('./results.js');
              await processResults(race.id, sess, resDoc.order);
              showToast(`Predictions locked & standings updated for all players! 🏁`, 'success');
              openRacePanel(race);
              renderRaces();
              return;
            }
          } catch (resErr) {
            console.warn('[Races] Standings recalculation error:', resErr);
          }
        }

        showToast(`${SESSION_LABELS[sess]} ${willBeLocked ? 'LOCKED' : 'UNLOCKED'}`, 'success');
        openRacePanel(race); // refresh panel
        renderRaces(); // refresh list
      } catch (err) {
        console.error('[Races] Failed to update session lock:', err);
        showToast('Failed to update session lock', 'error');
      }
    });
  });

  // Session void toggle (Admin)
  document.querySelectorAll('.btn-toggle-session-void').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const sess = btn.dataset.session;
      const currentlyVoided = btn.dataset.voided === 'true';
      const newCancelled = { ...(race.cancelledSessions || {}), [sess]: !currentlyVoided };
      try {
        await updateDocument('races', race.id, { cancelledSessions: newCancelled });
        race.cancelledSessions = newCancelled;
        showToast(`${SESSION_LABELS[sess]} ${!currentlyVoided ? 'VOIDED / CANCELLED' : 'RESTORED'}`, !currentlyVoided ? 'warning' : 'success');

        // Auto-complete race if all non-voided sessions have results
        if (!currentlyVoided && (race.status === 'locked' || race.status === 'active')) {
          const allSessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
          const nonVoidedSessions = allSessions.filter(s => newCancelled[s] !== true);
          let allDone = true;
          for (const s of nonVoidedSessions) {
            try {
              const res = await getDocument('results', `${race.id}_${s}`);
              if (!res?.calculatedAt) { allDone = false; break; }
            } catch { allDone = false; break; }
          }
          if (allDone) {
            await updateDocument('races', race.id, { status: 'completed' });
            race.status = 'completed';
            showToast('All sessions resolved — race auto-completed!', 'success');
          }
        }

        openRacePanel(race); // refresh panel
        renderRaces(); // refresh list
      } catch (err) {
        showToast('Failed to update session void status', 'error');
      }
    });
  });

  // Weekend type toggle
  document.querySelectorAll('.toggle-option[data-type]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const type = btn.dataset.type;
      try {
        await updateDocument('races', race.id, { weekendType: type });
        showToast(`Weekend type changed to ${type}`, 'success');
        closeSidePanel();
        renderRaces(); // refresh
      } catch (err) {
        showToast('Failed to update weekend type', 'error');
      }
    });
  });

  // Status transition
  document.getElementById('btn-status-transition')?.addEventListener('click', async () => {
    const next = nextStatus[race.status];
    if (!next) return;

    const confirmMessages = {
      active: 'This will open predictions for all players. Continue?',
      locked: 'This will freeze all predictions. No player can make changes after this. Continue?',
      completed: 'This will finalize the race and update the leaderboard. Continue?'
    };

    showModal({
      title: `${nextLabel[race.status]}?`,
      message: confirmMessages[next],
      confirmText: nextLabel[race.status],
      danger: next === 'locked',
      onConfirm: async () => {
        try {
          await updateDocument('races', race.id, { status: next });
          showToast(`Race status: ${next.toUpperCase()}`, 'success');
          closeSidePanel();
          renderRaces();
        } catch (err) {
          showToast('Failed to update status', 'error');
        }
      }
    });
  });

  // Enter results
  document.getElementById('btn-enter-results')?.addEventListener('click', () => {
    const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
    closeSidePanel();
    navigateTo('results', race.id, sessions[0]);
  });

  // Make prediction
  document.getElementById('btn-make-prediction')?.addEventListener('click', () => {
    const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
    const firstOpen = sessions.find(s => !isSessionLocked(race, s)) || sessions[0];
    closeSidePanel();
    navigateTo('predict', race.id, firstOpen);
  });

  // Individual session Predict buttons in panel (Non-Admin)
  document.querySelectorAll('.btn-panel-predict').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const s = btn.dataset.session;
      closeSidePanel();
      navigateTo('predict', race.id, s);
    });
  });

  // View race results
  document.getElementById('btn-panel-view-results')?.addEventListener('click', () => {
    const sessions = SESSION_KEYS[race.weekendType] || SESSION_KEYS.standard;
    closeSidePanel();
    navigateTo('results', race.id, sessions[sessions.length - 1]);
  });

  // Individual session View Results buttons
  document.querySelectorAll('.btn-session-view-results').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const s = btn.dataset.session;
      closeSidePanel();
      navigateTo('results', race.id, s);
    });
  });

  // Export button in Actions
  document.getElementById('btn-panel-export-excel')?.addEventListener('click', () => {
    openAdminExportModal(race.id);
  });

  // Individual Session Excel export buttons
  document.querySelectorAll('.btn-session-export-excel').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const s = btn.dataset.session;
      exportSessionToExcel(race, s);
    });
  });

  // Admin Driver replacement triggers
  if (admin) {
    const handleOpenReplace = (preselectedDriverId = null) => {
      openDriverReplacementModal({
        race,
        preselectedDriverId,
        onSaved: (updatedRace) => {
          const idx = _cachedRaces.findIndex(r => r.id === updatedRace.id);
          if (idx !== -1) _cachedRaces[idx] = updatedRace;
          openRacePanel(updatedRace);
          renderRaces();
        },
        onRestored: (updatedRace) => {
          const idx = _cachedRaces.findIndex(r => r.id === updatedRace.id);
          if (idx !== -1) _cachedRaces[idx] = updatedRace;
          openRacePanel(updatedRace);
          renderRaces();
        }
      });
    };

    document.getElementById('btn-manage-driver-replacements')?.addEventListener('click', () => handleOpenReplace());
    document.getElementById('btn-quick-add-sub')?.addEventListener('click', () => handleOpenReplace());
    document.getElementById('btn-add-another-sub-panel')?.addEventListener('click', () => handleOpenReplace(null));

    document.querySelectorAll('.btn-edit-replacement').forEach(b => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        handleOpenReplace(b.dataset.driverId);
      });
    });

    document.querySelectorAll('.btn-restore-driver').forEach(b => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        openRestoreDriverModal({
          race,
          driverId: b.dataset.driverId,
          onRestored: (updatedRace) => {
            const idx = _cachedRaces.findIndex(r => r.id === updatedRace.id);
            if (idx !== -1) _cachedRaces[idx] = updatedRace;
            openRacePanel(updatedRace);
            renderRaces();
          }
        });
      });
    });
  }

  // Delete race
  document.getElementById('btn-delete-race')?.addEventListener('click', () => {
    showModal({
      title: 'Delete Race',
      message: `This can't be undone. Delete ${race.name}?`,
      confirmText: 'Delete',
      danger: true,
      onConfirm: async () => {
        try {
          const deletedRound = race.round;
          await deleteDocument('races', race.id);
          
          // Re-index subsequent races so round numbers remain contiguous
          const existingRaces = await getAllDocuments('races');
          const racesToShift = existingRaces.filter(r => r.round > deletedRound);
          if (racesToShift.length > 0) {
            await Promise.all(
              racesToShift.map(r => updateDocument('races', r.id, { round: r.round - 1 }))
            );
          }

          showToast('Race deleted', 'success');
          closeSidePanel();
          renderRaces();
        } catch (err) {
          showToast('Failed to delete race', 'error');
        }
      }
    });
  });
}

/**
 * Open the new race creation panel
 */
function openNewRacePanel() {
  const html = `
    <div class="side-panel-header">
      <h2 class="text-display-sm">New Race</h2>
      <button class="btn btn-icon btn-ghost" id="close-panel" aria-label="Close panel">✕</button>
    </div>
    <div class="side-panel-body">
      <form id="new-race-form">
        <div class="form-group">
          <label class="form-label" for="race-name">Grand Prix Name</label>
          <input class="form-input" type="text" id="race-name" placeholder="Australian Grand Prix" required>
        </div>
        <div class="form-group">
          <label class="form-label" for="race-circuit">Circuit</label>
          <input class="form-input" type="text" id="race-circuit" placeholder="Albert Park" required>
        </div>
        <div class="form-group">
          <label class="form-label" for="race-country">Country</label>
          <input class="form-input" type="text" id="race-country" placeholder="Australia" required>
        </div>
        <div class="form-group">
          <label class="form-label" for="race-flag">Country Flag Emoji</label>
          <input class="form-input" type="text" id="race-flag" placeholder="🇦🇺" required>
        </div>
        <div class="form-group">
          <label class="form-label" for="race-round">Round Number</label>
          <input class="form-input" type="number" id="race-round" min="1" max="30" placeholder="1" required>
        </div>
        <div class="form-group">
          <label class="form-label" for="race-date">Race Date</label>
          <input class="form-input" type="date" id="race-date" required>
        </div>
        <div class="form-group">
          <label class="form-label" for="race-start-date">Weekend Dates</label>
          <input class="form-input" type="text" id="race-start-date" placeholder="12–14 Mar ${seasonYear}">
        </div>
        <div class="form-group">
          <label class="form-label">Weekend Type</label>
          <div class="toggle-group" style="margin-top: var(--space-2);">
            <button type="button" class="toggle-option active" data-type="standard" id="toggle-standard">Standard</button>
            <button type="button" class="toggle-option" data-type="sprint" id="toggle-sprint">Sprint</button>
          </div>
          <input type="hidden" id="race-weekend-type" value="standard">
        </div>
      </form>
    </div>
    <div class="side-panel-footer">
      <button class="btn btn-secondary" id="cancel-new-race">Cancel</button>
      <button class="btn btn-primary" id="save-new-race">Create Race</button>
    </div>
  `;

  openSidePanel(html);

  // Close handler
  document.getElementById('close-panel')?.addEventListener('click', closeSidePanel);
  document.getElementById('cancel-new-race')?.addEventListener('click', closeSidePanel);

  // Weekend type toggle
  let weekendType = 'standard';
  document.querySelectorAll('.toggle-option[data-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      weekendType = btn.dataset.type;
      document.getElementById('race-weekend-type').value = weekendType;
      document.querySelectorAll('.toggle-option[data-type]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  // Save handler
  document.getElementById('save-new-race')?.addEventListener('click', async () => {
    const name = document.getElementById('race-name').value.trim();
    const circuit = document.getElementById('race-circuit').value.trim();
    const country = document.getElementById('race-country').value.trim();
    const flag = document.getElementById('race-flag').value.trim();
    const round = parseInt(document.getElementById('race-round').value);
    const raceDate = document.getElementById('race-date').value;
    const startDate = document.getElementById('race-start-date').value.trim();

    if (!name || !circuit || !country || !round || !raceDate) {
      showToast('Please fill in all required fields', 'warning');
      return;
    }

    try {
      // 1. Shift existing races with round >= target round up (+1)
      const existingRaces = await getAllDocuments('races');
      const racesToShift = existingRaces.filter(r => r.round >= round);
      if (racesToShift.length > 0) {
        await Promise.all(
          racesToShift.map(r => updateDocument('races', r.id, { round: r.round + 1 }))
        );
      }

      // 2. Generate a unique document ID for the new race
      const raceId = `r_${Date.now()}`;

      await setDocument('races', raceId, {
        name,
        circuit,
        country,
        countryFlag: flag || '🏁',
        round,
        weekendType,
        startDate,
        raceDate,
        status: 'upcoming'
      });

      showToast(`${name} inserted as Round ${round}!`, 'success');
      closeSidePanel();
      renderRaces();
    } catch (err) {
      showToast('Failed to create race', 'error');
      console.error('[Races] Create error:', err);
    }
  });
}

// --- Exports ---
export {
  renderRaces
};
