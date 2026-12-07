export const archiveMode = typeof location !== 'undefined' && new URLSearchParams(location.search).get('season') === '2026';
export const seasonYear = archiveMode ? 2026 : 2027;

export function collectionPath(name) {
  return archiveMode || name === 'messages' ? name : 'seasons/2027/' + name;
}

// Source: https://www.formula1.com/en/racing/2027 (weekend dates, not session start times).
const weekends = [
  ['Bahrain','Sakhir','Bahrain','🇧🇭','03-14',1],
  ['Saudi Arabian','Jeddah','Saudi Arabia','🇸🇦','03-21'],
  ['Australian','Albert Park','Australia','🇦🇺','04-04',1],
  ['Japanese','Suzuka','Japan','🇯🇵','04-11',1],
  ['Chinese','Shanghai','China','🇨🇳','04-18'],
  ['Miami','Miami International','USA','🇺🇸','05-02'],
  ['Canadian','Circuit Gilles Villeneuve','Canada','🇨🇦','05-23',1],
  ['Monaco','Monte Carlo','Monaco','🇲🇨','06-06',1],
  ['Portuguese','Portimão','Portugal','🇵🇹','06-20'],
  ['British','Silverstone','UK','🇬🇧','07-04',1],
  ['Austrian','Red Bull Ring','Austria','🇦🇹','07-11'],
  ['Belgian','Spa-Francorchamps','Belgium','🇧🇪','07-25'],
  ['Hungarian','Hungaroring','Hungary','🇭🇺','08-01'],
  ['Italian','Monza','Italy','🇮🇹','09-05',1],
  ['Spanish','Madrid','Spain','🇪🇸','09-12'],
  ['Azerbaijan','Baku','Azerbaijan','🇦🇿','09-26'],
  ['Turkish','Istanbul Park','Türkiye','🇹🇷','10-03'],
  ['Singapore','Marina Bay','Singapore','🇸🇬','10-10'],
  ['United States','Circuit of the Americas','USA','🇺🇸','10-24'],
  ['Mexico City','Autódromo Hermanos Rodríguez','Mexico','🇲🇽','10-31'],
  ['São Paulo','Interlagos','Brazil','🇧🇷','11-07',1],
  ['Las Vegas','Las Vegas Strip','USA','🇺🇸','11-20'],
  ['Qatar','Lusail','Qatar','🇶🇦','12-05',1],
  ['Abu Dhabi','Yas Marina','UAE','🇦🇪','12-12',1]
];

export const calendar2027 = weekends.map(([name,circuit,country,flag,end,sprint], index) => {
  const race = '2027-' + end;
  const last = new Date(race + 'T12:00:00Z');
  const first = new Date(last.getTime() - 2 * 86400000);
  const format = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short', timeZone:'UTC'});
  return {round:index + 1, name:name + ' Grand Prix', circuit, country, flag, sprint:!!sprint,
    dates:{weekend:format.formatRange(first,last) + ' 2027', race}};
});

export function nextSession(races, now = Date.now()) {
  let next = null;
  for (const race of races) {
    if (race.status === 'completed') continue;
    const keys = race.weekendType === 'sprint' ? ['sprint_quali','sprint','quali','race'] : ['quali','race'];
    for (const key of keys) {
      if (race.cancelledSessions?.[key]) continue;
      const start = race.sessionTimes?.[key] || (key === 'race' ? race.raceDate : '');
      if (!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(start)) continue;
      const time = Date.parse(start);
      if (time > now && (!next || time < next.time)) next = {race, key, start, time};
    }
  }
  return next;
}

export function driverIdentity(id, race, lookup) {
  const sub = race?.driverReplacements?.[id];
  const driver = sub || lookup(id);
  return {id: sub ? sub.driverId || 'sub-' + encodeURIComponent(sub.name.normalize('NFKC').toLowerCase()) : id,
    name: driver?.name || id, team: driver?.team || lookup(id)?.team || 'Unknown'};
}

// Rebuild from confirmed classifications so a correction replaces the previous award.
export function seasonStandings(results, races, lookup) {
  const drivers = new Map(), constructors = new Map();
  const weekends = new Map(races.map(r => [r.id,r]));
  const racePoints = [25,18,15,12,10,8,6,4,2,1];
  const sprintPoints = [8,7,6,5,4,3,2,1];
  for (const result of results) {
    const race = weekends.get(result.raceId);
    if (!race || !result.calculatedAt || race.cancelledSessions?.[result.session]) continue;
    const main = result.session === 'race';
    if (!main && result.session !== 'sprint') continue;
    const order = result.classification || (result.order || []).map(id => driverIdentity(id,race,lookup));
    order.forEach((driver,index) => {
      const points = (main ? racePoints : sprintPoints)[index] || 0;
      for (const [map,id,name] of [[drivers,driver.id,driver.name],[constructors,driver.team,driver.team]]) {
        const row = map.get(id) || {name, points:0, finishes:[]};
        row.points += points;
        if (main) row.finishes[index] = (row.finishes[index] || 0) + 1;
        map.set(id,row);
      }
    });
  }
  function rank(map) {
    return [...map.values()].sort((a,b) => {
      if (a.points !== b.points) return b.points-a.points;
      for (let i=0; i<Math.max(a.finishes.length,b.finishes.length); i++) {
        const diff = (b.finishes[i] || 0) - (a.finishes[i] || 0);
        if (diff) return diff;
      }
      return a.name.localeCompare(b.name);
    });
  }
  return {drivers:rank(drivers), constructors:rank(constructors)};
}
