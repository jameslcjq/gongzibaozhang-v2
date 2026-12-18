/** 工资报表共用的黑白纸面样式。仅用于显式打印 profile，不改变旧原始 HTML 调用。 */
export const MONTHLY_REPORT_PRINT_CSS = `
  .sheet[data-report-kind="automatic"] .grid td,
  .sheet[data-report-kind="insurance"] .grid td,
  .sheet[data-report-kind="summary"] .grid td,
  .sheet[data-report-kind="retired-housing"] .grid td {
    border-width: .6pt;
    font-family: inherit;
    line-height: 1.2;
    vertical-align: middle;
    overflow: visible;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .sheet[data-report-kind="automatic"] .grid td { font-size: 10pt; padding: 1.2pt 2.2pt; }
  .sheet[data-report-kind="insurance"] .grid td { font-size: 9.5pt; line-height: 1.1; padding: .75pt 3pt; }
  .sheet[data-report-kind="summary"] .grid td { font-size: 9pt; padding: 2pt 1.5pt; }
  .sheet[data-report-kind="retired-housing"] .grid td { font-size: 10pt; padding: 1.5pt 3pt; }
  .sheet[data-report-kind="automatic"] .grid .r-title td,
  .sheet[data-report-kind="insurance"] .grid .r-title td,
  .sheet[data-report-kind="summary"] .grid .r-title td,
  .sheet[data-report-kind="retired-housing"] .grid .r-title td { border: none; }
  .sheet[data-report-kind="automatic"] .grid [data-source-row="0"] td,
  .sheet[data-report-kind="insurance"] .grid [data-source-row="0"] td,
  .sheet[data-report-kind="summary"] .grid [data-source-row="0"] td,
  .sheet[data-report-kind="retired-housing"] .grid [data-source-row="0"] td {
    font-size: 16pt; font-weight: 700; line-height: 1.3; letter-spacing: 1pt;
    text-align: center; padding: 3pt 0 5pt;
  }
  .sheet[data-report-kind="automatic"] .grid [data-source-row="1"] td,
  .sheet[data-report-kind="insurance"] .grid [data-source-row="1"] td {
    font-size: 10pt; text-align: right; font-weight: 400; padding-bottom: 3pt;
  }
  .sheet[data-report-kind="automatic"] .grid [data-source-row="2"] td,
  .sheet[data-report-kind="insurance"] .grid [data-source-row="2"] td {
    font-size: 11pt; font-weight: 600; text-align: center; padding: 3pt 0;
  }
  .sheet[data-report-kind="automatic"] .grid .r-head td,
  .sheet[data-report-kind="insurance"] .grid .r-head td,
  .sheet[data-report-kind="summary"] .grid .r-head td,
  .sheet[data-report-kind="retired-housing"] .grid .r-head td { text-align: center; font-weight: 600; }
  .sheet[data-report-kind="automatic"] .grid td.num,
  .sheet[data-report-kind="insurance"] .grid td.num,
  .sheet[data-report-kind="summary"] .grid td.num,
  .sheet[data-report-kind="retired-housing"] .grid td.num {
    text-align: right; white-space: nowrap; overflow-wrap: normal;
    font-variant-numeric: tabular-nums;
  }
  /* R-PRINT-20261020-01：窄金额列使用紧凑数字字体，保留完整金额与溢出校验。 */
  .sheet[data-report-kind="insurance"] .grid td.num {
    font-family: Arial, sans-serif; font-size: 8pt; padding-left: 1pt; padding-right: 1pt;
  }
  .sheet[data-report-kind="summary"] .grid [data-source-row="2"] td,
  .sheet[data-report-kind="summary"] .grid [data-source-row="6"] td {
    font-size: 11pt; font-weight: 600; text-align: center; padding: 4pt 2pt;
  }
  .sheet[data-report-kind="summary"] .grid [data-source-row="5"] td,
  .sheet[data-report-kind="summary"] .grid [data-source-row="9"] td {
    border: none; font-size: 9pt; text-align: left; white-space: normal;
  }
  .sheet[data-report-kind="summary"] .grid [data-source-row="3"] td,
  .sheet[data-report-kind="summary"] .grid [data-source-row="7"] td {
    font-weight: 600; text-align: center;
  }
`
