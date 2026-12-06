const heading = /^ {0,3}#{1,6}[ \t]+(.*)$/;

export function pageMapSection(lines, section) {
  const name = section.toLowerCase();
  const start = lines.findIndex(line => heading.exec(line)?.[1].replace(/<!--.*?-->/g, '')
    .trim().replace(/[ \t]+#+$/, '').replace(/[ \t]+/g, ' ').toLowerCase() === name);
  if (start < 0) return null;
  const next = lines.findIndex((line, index) => index > start && heading.test(line));
  return {start, limit: next < 0 ? lines.length : next};
}

const cellValue = cell => cell.trim().replace(/^`([^`]+)`$/, '$1').replace(/\\\|/g, '|').replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

export function pageMapRowCells(line) {
  const row = line.trim();
  return row.startsWith('|') ? row.slice(1).replace(/\|$/, '').split(/(?<!\\)\|/).map(cellValue) : [];
}
