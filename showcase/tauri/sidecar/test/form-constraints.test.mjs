import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectTextLimit, findFormFields, findTextLimits} from '../form-constraints.mjs';
import {toolLog} from '../safety.mjs';

test('distinguishes word limits from HTML character limits without returning text', () => {
  const text = Array.from({length:360}, (_, i) => `word${i}`).join(' ');
  const words = inspectTextLimit({text, maximum:300, unit:'words'});
  assert.equal(words.actual, 360);
  assert.equal(words.withinLimit, false);
  assert.equal(JSON.stringify(words).includes('word0'), false);
  assert.equal(JSON.stringify(toolLog({name:'check_form_text_limit', args:{text, unit:'words', maximum:300}})).includes('word0'), false);
  const short = Array.from({length:294}, () => 'word').join(' ');
  assert.equal(inspectTextLimit({text:short, maximum:300, unit:'words'}).withinLimit, true);
  assert.equal(inspectTextLimit({text:short, maximum:300, unit:'characters'}).withinLimit, false);
  assert.equal(inspectTextLimit({text:'😀', maximum:1, unit:'characters'}).withinLimit, false);
  assert.throws(() => inspectTextLimit({text:'x', maximum:3, unit:'bytes'}), /unit/);
});

test('extracts explicit validation limits without guessing the unit', () => {
  assert.deepEqual(findTextLimits('You entered 360 words. Maximum 300 words.'), [{unit:'words', maximum:300}]);
  assert.deepEqual(findTextLimits('At most 300 characters'), [{unit:'characters', maximum:300}]);
  assert.deepEqual(findTextLimits('300 words maximum; limit of 900 characters'), [{unit:'characters', maximum:900}, {unit:'words', maximum:300}]);
  assert.deepEqual(findTextLimits('There are 360 words and 300 characters.'), []);
  assert.equal(JSON.stringify(toolLog({name:'find_form_text_limits', args:{message:'private content maximum 300 words'}})).includes('private content'), false);
});

test('finds semantic equivalents only among observed controls', () => {
  const found = findFormFields({target:'Work Experience', controls:[{id:'e2', label:'Professional Experience', role:'textbox'}, {id:'e3', label:'Email', role:'textbox'}]});
  assert.equal(found.length, 1);
  assert.equal(found[0].id, 'e2');
  assert.deepEqual(findFormFields({target:'Work Experience', controls:[{id:'e3', label:'Email'}]}), []);
  assert.equal(JSON.stringify(toolLog({name:'find_form_field', args:{target:'Work Experience', controls:[{id:'e2',label:'secret text'}]}})).includes('secret text'), false);
});
