/** Only static feedback leaves the validator. A label, URL or heading can contain instructions. */
const errors = {
  'unclosed-fence': 'Close the code fence with the same marker and at least as many characters.',
  'heading-jump': 'Use the next heading level without skipping a level.',
  'heading-empty': 'Give the empty heading a descriptive name or remove it.',
  'heading-space': 'Put a space after the heading marks.',
  'duplicate-h1': 'Use one document H1 and lower levels for sections.',
  'table-width': 'Match the header cell count in this row. Escape literal pipes.',
  'empty-item': 'Complete or remove the empty list item.',
  'empty-url': 'Supply the intended destination or remove the empty link or image.',
  'empty-link': 'Give the link an accessible name describing its destination.',
};

const warnings = {
  'code-language': 'Label the fenced example with its language when known.',
  'wide-table': 'Consider splitting the wide table into smaller comparisons.',
  'empty-header': 'Give each table column a descriptive header.',
  'image-alt': 'Describe informative images in alt text. Leave decorative images empty.',
  'link-label': 'Replace vague link text with a description of the destination.',
  'list-depth': 'Flatten deeply nested items or group them under headings.',
  'long-paragraph': 'Split the long paragraph at changes of topic.',
  emphasis: 'Reserve emphasis for a few key terms.',
  'missing-h1': 'Open the document with one descriptive H1.',
  'article-title': 'Use a concise H1 naming the article topic in natural language.',
  'article-intro': 'Introduce the main topic briefly before the first section.',
  sections: 'Break the long text into sections with descriptive headings.',
  'guide-steps': 'Number sequential actions as steps. Keep unordered material as bullets.',
};

const messages = { ...errors, ...warnings };
export type Rule = keyof typeof errors | keyof typeof warnings;
export type Finding = {
  code: string;
  line: number;
  severity: 'error' | 'warning';
  message: string;
};

export function finding(code: Rule, line: number): Finding {
  return { code, line, severity: code in errors ? 'error' : 'warning', message: messages[code] };
}
