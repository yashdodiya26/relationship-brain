const {test}=require('node:test');
const assert=require('node:assert/strict');
const {relationships,signals}=require('../src/dashboard/public/command-center');
const rows=[{id:1,name:'Zeta',message_count:'4',open_tasks:1,last_contact:'2026-01-01'},{id:2,name:'Alpha',email:'alpha@example.test',message_count:8,open_tasks:0,last_contact:'2026-11-01'},{id:3,name:'No history',message_count:null,open_tasks:0,last_contact:null}];
test('sorts by actual last contact and searches contact identifiers',()=>{assert.equal(relationships(rows)[0].id,'2');assert.equal(relationships(rows,'example.test')[0].id,'2');assert.equal(relationships(rows,'missing').length,0)});
test('limits graph to requested maximum',()=>assert.equal(relationships(rows,'',1).length,1));
test('returns only grounded rule signals and handles unavailable data',()=>{assert.equal(signals(null,null).length,0);const s=signals({overdue:2,upcomingMeetings:1},rows,Date.parse('2026-12-22'));assert.equal(s.length,4);assert.match(s[0].detail,/2 overdue/);assert.match(s[1].detail,/2 customers/);assert.equal(signals({overdue:0,upcomingMeetings:0},[],Date.now()).length,0)});
