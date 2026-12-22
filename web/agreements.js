import { escape, saved, short } from './common.js';
import { examples, recorded, runs, when } from './picture.js';

const $ = selector => document.querySelector(selector);
const mine = saved().filter(d => d.deadline);
$('#mine').hidden = !mine.length;
$('#mine .runs').innerHTML = mine.map(({ id, title, deadline }) => `<div>
  <div><a href="agreement.html?id=${escape(id)}">${escape(title)}</a><p class="num">${escape(short(id))}</p></div>
  <p>${deadline * 1000 > Date.now() ? 'Deadline' : 'Closed to sales'} ${when(deadline)}</p></div>`).join('');
try { runs($('#runs'), await recorded(), Object.keys(examples)); }
catch { $('#runs').textContent = 'The recorded agreements didn’t load. Refresh the page.'; }
