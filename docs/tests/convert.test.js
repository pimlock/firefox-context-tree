import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeText, toMarkdown } from '../src/markdown/convert.js';

const LINKS = { './a/': 'https://docs.test/a.md', '../b/': 'https://docs.test/b.md' };
const convert = (source, options) => toMarkdown(source, { resolveLink: href => LINKS[href] ?? href, ...options });

test('keeps ordinary Markdown as written and drops imports and comments', () => {
  const markdown = `## Żółć… 🎉

| A | B |
| --- | --- |
| \`<id>\` | \`{x}\` |

\`\`\`json
{"id": "<Aside>"}
\`\`\``;
  assert.equal(convert(`import { Aside } from 'x';\n\n{/* internal */}\n\n${markdown}\n`), markdown);
});

test('resolves links and leaves the rest of the link as written', () => {
  assert.equal(
    convert('[see ./a/ *now*](./a/ "t"), [x](https://x.test/) and [r]\n\n[r]: ../b/'),
    '[see ./a/ *now*](https://docs.test/a.md "t"), [x](https://x.test/) and [r]\n\n[r]: https://docs.test/b.md',
  );
});

test('turns asides into labelled quotes', () => {
  assert.equal(
    convert('<Aside>\n  One\n  two.\n\n  - Three\n</Aside>'),
    '> **Note**\n>\n> One\n> two.\n>\n> - Three',
  );
  assert.equal(
    convert('<Aside type="caution" title="Careful">Keep **it** safe.</Aside>'),
    '> **Careful**\n>\n> Keep **it** safe.',
  );
  assert.equal(
    convert(':::tip[Try this]\nSee [a](./a/).\n:::'),
    '> **Try this**\n>\n> See [a](https://docs.test/a.md).',
  );
  assert.equal(convert('<Aside>Keep {/* internal */}it.</Aside>'), '> **Note**\n>\n> Keep it.');
  assert.equal(convert(':::danger\nStop.\n:::'), '> **Danger**\n>\n> Stop.');
});

test('keeps a component inside its list item', () => {
  assert.equal(
    convert(`<Steps>
1. First

   <Aside type="tip">
     Hint
     more
   </Aside>
2. Second
   \`\`\`sh
   run
   \`\`\`
</Steps>`),
    `1. First

   > **Tip**
   >
   > Hint
   > more
2. Second
   \`\`\`sh
   run
   \`\`\``,
  );
});

test('turns cards into lists', () => {
  assert.equal(
    convert(`<CardGrid>
  <Card title="One" icon="star">
    Text
    more.
  </Card>
  <Card title="Two">Last.</Card>
</CardGrid>`),
    '- **One**\n\n  Text\n  more.\n\n- **Two**\n\n  Last.',
  );
  assert.equal(
    convert(`<CardGrid>
  <LinkCard title="A" description="About a." href="./a/" />
  <LinkCard title="B" href="../b/" />
</CardGrid>`),
    '- [A](https://docs.test/a.md): About a.\n- [B](https://docs.test/b.md)',
  );
});

test('turns tabs into labelled sections and keeps code indentation', () => {
  assert.equal(
    convert('<details>\n<summary>Manual install</summary>\n\nOpen `about:addons`.\n</details>'),
    '**Manual install**\n\nOpen `about:addons`.',
  );
  assert.equal(
    convert(`<Tabs>
  <TabItem label="macOS">
    \`\`\`sh
    if x; then
      y
    fi
    \`\`\`
  </TabItem>
  <TabItem label="Linux">Text</TabItem>
</Tabs>`),
    '**macOS**\n\n```sh\nif x; then\n  y\nfi\n```\n\n**Linux**\n\nText',
  );
});

test('keeps keys, line breaks and explicit spaces', () => {
  assert.equal(
    convert("Press{' '}\n<kbd>K</kbd>.\n\n{' '}\n\n| A |\n| --- |\n| x<br />y |"),
    'Press \n<kbd>K</kbd>.\n\n| A |\n| --- |\n| x<br/>y |',
  );
  assert.equal(convert("<Aside>Press{' '}<kbd>K</kbd></Aside>"), '> **Note**\n>\n> Press <kbd>K</kbd>');
  assert.equal(
    convert('Press <Shortcut mac="Command+Shift+." other="Ctrl+Shift+." />.'),
    'Press <kbd>Command+Shift+.</kbd> (macOS) / <kbd>Ctrl+Shift+.</kbd> (Windows/Linux).',
  );
  assert.equal(convert('Press <Shortcut mac="Enter" />.'), 'Press <kbd>Enter</kbd>.');
});

test('keeps escaped text escaped', () => {
  assert.equal(convert('Replace \\<name> or &lt;name&gt;.'), 'Replace \\<name> or &lt;name&gt;.');
  assert.equal(convert('<Aside title="Use &lt;id&gt;">x</Aside>'), '> **Use \\<id>**\n>\n> x');
});

test('escapes plain text from frontmatter', () => {
  assert.equal(escapeText('Use <id> tags'), 'Use \\<id> tags');
  assert.equal(escapeText('A [b] *c* _d_ `e` &lt; \\\n  f'), 'A \\[b\\] \\*c\\* \\_d\\_ \\`e\\` \\&lt; \\\\ f');
  assert.equal(escapeText('__init__'), '\\_\\_init\\_\\_');
  assert.equal(escapeText('FAQ & read_only (bw) > x'), 'FAQ & read_only (bw) > x');
});

test('reads files with Windows line endings', () => {
  assert.equal(convert('<Aside>\r\n  a\r\n  b\r\n</Aside>\r\n'), '> **Note**\n>\n> a\n> b');
});

test('describes images that have no stable URL', () => {
  assert.equal(convert('![The sidebar](../../assets/a.png)'), '[Image: The sidebar]');
  assert.equal(convert('![Logo](https://x.test/a.png)'), '![Logo](https://x.test/a.png)');
});

test('describes screenshots', () => {
  assert.equal(convert('<Screenshot name="a" width="720" alt="The [sidebar]" />'), '[Image: The \\[sidebar\\]]');
});

test('refuses MDX it cannot convert instead of dropping it', () => {
  assert.throws(() => convert('<FileTree>\n- a\n</FileTree>'), /<FileTree>/);
  assert.throws(() => convert('A <Badge text="new" /> page'), /<Badge>/);
  assert.throws(() => convert('Total: {1 + 1}'), /\{1 \+ 1\}/);
  assert.throws(() => convert('<Card title={name}>x</Card>'), /title.*<Card>/);
  assert.throws(() => convert('<Card {...p}>x</Card>'), /\{\.\.\.p\}.*<Card>/);
});

test('reads plain Markdown pages without MDX rules', () => {
  const markdown = 'Use {braces} and <https://x.test>.';
  assert.equal(convert(markdown, { mdx: false }), markdown);
});
