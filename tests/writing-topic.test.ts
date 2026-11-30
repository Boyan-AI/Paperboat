import {test} from 'node:test';
import assert from 'node:assert/strict';
import {needsWritingTopic,isWritingClarification} from '../src/shared/writing';
/** 数字需要主题，明确短主题与正常正文不能被误判。 */
test('写作主题与澄清边界',()=>{assert.equal(needsWritingTopic('11'),true);assert.equal(needsWritingTopic('写春雨'),false);assert.equal(needsWritingTopic('写一段海边民宿的介绍，语气自然'),false);assert.equal(isWritingClarification('再补一句你想写的主题'),true);assert.equal(isWritingClarification('请提供你想写的主题。'),true);assert.equal(isWritingClarification('春雨落在窗前，润湿了青石小路。'),false);});
