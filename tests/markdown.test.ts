import {describe,expect,test} from 'bun:test';
import {renderMarkdown} from '../src/utils/markdown';

describe('note Markdown',()=>{
  test('renders headings, formatting and lists',()=>{
    const output=renderMarkdown('# hi\n\n**bold** *italic* ~~gone~~\n\n- item');
    expect(output).toContain('<h1>hi</h1>');
    expect(output).toContain('<strong>bold</strong>');
    expect(output).toContain('<em>italic</em>');
    expect(output).toContain('<s>gone</s>');
    expect(output).toContain('<li>item</li>');
  });
  test('retains line breaks and fenced code',()=>{
    expect(renderMarkdown('one\ntwo')).toContain('<br>');
    expect(renderMarkdown('\x60\x60\x60\n<test>\n\x60\x60\x60')).toContain('&lt;test&gt;');
  });
  test('renders tables and safe links',()=>{
    expect(renderMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |')).toContain('<table>');
    const link=renderMarkdown('[site](https://example.com)');
    expect(link).toContain('href="https://example.com"');
    expect(link).toContain('rel="noopener noreferrer"');
  });
  test('blocks raw HTML, dangerous links and external image loading',()=>{
    expect(renderMarkdown('<script>alert(1)</script>')).not.toContain('<script>');
    expect(renderMarkdown('[bad](javascript:alert(1))')).not.toContain('href=');
    expect(renderMarkdown('![picture](https://example.com/image.png)')).not.toContain('<img');
    expect(renderMarkdown('![picture](https://example.com/image.png)')).toContain('picture');
  });
});
