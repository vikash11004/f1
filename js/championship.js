import { seasonStandings } from './season.js';
import { getDriverById, getTeamById } from './seed.js';
import { listenToCollection } from './firebase.js';
import { escapeHTML, pageHeading } from './design.js';

export function championshipTables(results, races) {
  const standings = seasonStandings(results, races, getDriverById);
  return ['drivers', 'constructors'].map(kind => {
    const rows = standings[kind];
    const title = kind === 'drivers' ? 'Drivers' : 'Constructors';
    return `<section class="card championship-table"><h2 class="text-display-sm">${title}’ championship</h2>
      ${rows.length ? `<div class="table-responsive"><table class="score-breakdown"><thead><tr><th>Rank</th><th>${title}</th><th>Race wins</th><th>Points</th></tr></thead>
      <tbody>${rows.map((row,i) => `<tr><td>${i+1}</td><td>${escapeHTML(kind === 'drivers' ? row.name : getTeamById(row.name)?.name || row.name)}</td><td>${row.finishes[0] || 0}</td><td>${row.points}</td></tr>`).join('')}</tbody></table></div>` : '<p>Standings begin with the first confirmed Sprint or race result.</p>'}</section>`;
  }).join('');
}

export function renderChampionship() {
  const page = document.getElementById('championship-page');
  page.innerHTML = pageHeading('2027 WORLD CHAMPIONSHIP', 'Drivers & Teams', 'Points from confirmed Grands Prix and Sprints.') +
    '<div class="championship-grid" aria-live="polite">Loading classifications…</div>';
  const area = page.querySelector('.championship-grid');
  let races, results;
  const update = () => {
    if (races && results) area.innerHTML = championshipTables(results, races);
  };
  const onError = () => {
    area.innerHTML = '<p>Could not load championship standings.</p><button class="btn btn-secondary">Retry</button>';
    area.querySelector('button').onclick = () => window.dispatchEvent(new Event('hashchange'));
  };
  const stop = [
    listenToCollection('races', rows => { races = rows; update(); }, [], {onError}),
    listenToCollection('results', rows => { results = rows; update(); }, [], {onError})
  ];
  return () => stop.forEach(unsubscribe => unsubscribe());
}
