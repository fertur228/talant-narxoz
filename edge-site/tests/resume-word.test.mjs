import test from 'node:test';
import assert from 'node:assert/strict';
import {wordPreview} from '../../students/static/students/resume-word.mjs';

test('Word paragraphs keep match offsets and reuse a match for repeated words', () => {
  const result = wordPreview([
    {text:'Навыки', heading:true},
    {text:'SQL и SQL'},
    {text:'Мой профиль', links:[{start:0, end:11, url:'https://github.com/portfolio-demo'}]},
  ], [['SQL']]);
  assert.equal(result.pages.length, 1);
  assert.equal(result.hasText, true);
  assert.equal(result.pages[0].paragraphs[0].heading, true);
  assert.equal(result.items.length, 2);
  const marks = result.pages[0].paragraphs[1].marks;
  assert.equal(marks[0].id, marks[1].id);
  assert.deepEqual(marks.map(({start,end}) => [start,end]), [[0,3],[6,9]]);
});

test('Word with no readable text can be previewed and canceled', () => {
  const result = wordPreview([{text:' \n '}], []);
  assert.equal(result.hasText, false);
  assert.deepEqual(result.items, []);
  assert.equal(result.pages.length, 1);
  assert.throws(() => wordPreview([{text:'Python'}], [], {signal:AbortSignal.abort()}), {name:'AbortError'});
});

test('Word highlights phone and email captions and groups equivalent phone formats', () => {
  const result = wordPreview([
    {text:'Написать', links:[{start:0, end:8, url:'mailto:first%2Bcv@example.org'}]},
    {text:'Позвонить', links:[{start:0, end:9, url:'tel:+77011234567'}]},
    {text:'+7 (701) 123-45-67'},
    {text:'second@example.org'},
  ], []);
  const page = result.pages[0].paragraphs;
  assert.deepEqual(result.items.map(item => item.field), ['contact_email','phone','contact_email']);
  assert.deepEqual(page.map(line => line.text.slice(line.marks[0].start, line.marks[0].end)),
    ['Написать','Позвонить','+7 (701) 123-45-67','second@example.org']);
  assert.equal(page[1].marks[0].id, page[2].marks[0].id);
});
