import assert from 'node:assert/strict';
globalThis.window = {__signedIn: true, __isAdmin: true, __writes: []};
const db = await import('./fixtures/firebase.js');
const {seedData, seasonSeedRecords} = await import('../js/seed.js');
await db.setDocument('races','r01',{name:'Custom opening round',status:'active'});
await db.setDocument('drivers','nor',{name:'Custom driver'});
assert.equal(await seedData(),true);
for (const [kind, rows] of Object.entries(seasonSeedRecords())) {
  for (const row of rows) assert.ok(await db.getDocument(kind,row.id));
}
assert.equal((await db.getDocument('races','r01')).name,'Custom opening round');
assert.equal((await db.getDocument('drivers','nor')).name,'Custom driver');
assert.equal(await seedData(),false);
assert.ok(window.__writes.every(({c}) => ['teams','drivers','races'].includes(c)));
console.log('PASS partial 2027 seed repair, repeat setup and preservation of edited records');
