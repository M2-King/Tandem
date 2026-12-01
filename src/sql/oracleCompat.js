// Oracle-style SQL on SQLite: what a database class writes for Oracle, run on
// the SQLite database in the project (offline, no account). Close to Oracle,
// not identical; a real Oracle database is one choice away in Database.
//
// translate(sql) rewrites the Oracle-only parts of a script into SQLite and
// keeps every line where it was (error lines stay right):
//   DESC t                         the columns of t (Name, Null?, Type)
//   SET / SPOOL / PROMPT / COLUMN… SQL*Plus settings: left out
//   ALTER SESSION …; a line "/"    left out
//   DROP TABLE t CASCADE CONSTRAINTS [PURGE]   DROP TABLE t, foreign keys not checked
//   SYSDATE, SYSTIMESTAMP          the date and time now
//   MINUS                          EXCEPT
//   FETCH FIRST n ROWS ONLY, OFFSET m ROWS FETCH NEXT n ROWS ONLY   LIMIT
//   DATE '2024-01-31'              '2024-01-31'
//   EXTRACT(YEAR FROM d)           the year of d
// Strings, quoted names and comments are never changed.
//
// addFunctions(db) adds Oracle's functions to a sql.js database: TO_DATE,
// TO_CHAR, TO_NUMBER, NVL, NVL2, DECODE, MOD, TRUNC, ADD_MONTHS,
// MONTHS_BETWEEN, LAST_DAY, INITCAP, LPAD, RPAD, INSTR (3 and 4 arguments),
// SUBSTR (Oracle's: position 0 is 1), GREATEST, LEAST; plus a DUAL table.
//
// Dates are text in SQLite: 'YYYY-MM-DD', or 'YYYY-MM-DD HH:MM:SS' with a time.

const SQLPLUS = /^(?:SET|SPO|SPOOL|PRO|PROMPT|COL|COLUMN|CLEAR|CL|TTITLE|BTITLE|BREAK|COMPUTE|REM|REMARK|SHOW|SHO|WHENEVER|PAUSE|ACCEPT|DEFINE|UNDEFINE|CONNECT|CONN|DISCONNECT|DISC|EXIT|QUIT|TIMING|STORE|HOST|PASSWORD)\b|^@/i;
const SESSION = /^(?:ALTER\s+SESSION|PURGE\s+RECYCLEBIN)\b/i;
const DESC = /^DESC(?:RIBE)?\s+((?:"[^"\n]+"|[A-Za-z_][\w$#]*)(?:\.(?:"[^"\n]+"|[A-Za-z_][\w$#]*))?)\s*;?\s*$/i;

export const CASCADE_MARK = '/*tandem:cascade*/';

const newlines = (text) => text.replace(/[^\n]/g, '');
// A replacement that keeps the line breaks of what it replaces.
const keep = (replacement) => (match, ...groups) => {
  const out = typeof replacement === 'function' ? replacement(match, ...groups) : replacement;
  return out + newlines(match);
};

const unquote = (name) => name.split('.').pop().replace(/^"|"$/g, '');
const sqlString = (text) => `'${String(text).replace(/'/g, "''")}'`;

function describe(name) {
  return (
    `SELECT name AS "Name", CASE WHEN "notnull" = 1 OR pk > 0 THEN 'NOT NULL' ELSE '' END AS "Null?", upper(type) AS "Type" ` +
    `FROM pragma_table_info(${sqlString(unquote(name))}) /*tandem:desc ${name.replace(/\*\//g, '')}*/;`
  );
}

// A statement as the person wrote it, for the results: DESC t, not the query it became.
export function shownSql(sql) {
  const desc = /\/\*tandem:desc (.+?)\*\//.exec(sql);
  if (desc) return `DESC ${desc[1]}`;
  return sql.replace(/\s*\/\*tandem:cascade\*\//, '').trim();
}

// Rewrites in a piece of code (no strings, quoted names or comments in it).
// `beforeString`: a string literal follows straight after.
function code(text, beforeString) {
  let out = text
    .replace(/\bDROP\s+TABLE\s+((?:"[^"]+"|[\w$#]+)(?:\.(?:"[^"]+"|[\w$#]+))?)\s+CASCADE\s+CONSTRAINTS(?:\s+PURGE)?\b/gi, keep((m, name) => `DROP TABLE ${name} ${CASCADE_MARK}`))
    .replace(/\bDROP\s+TABLE\s+((?:"[^"]+"|[\w$#]+)(?:\.(?:"[^"]+"|[\w$#]+))?)\s+PURGE\b/gi, keep((m, name) => `DROP TABLE ${name}`))
    .replace(/\bSYS(?:DATE|TIMESTAMP)\b(?!\s*\()/gi, 'ora_sysdate()')
    .replace(/\bMINUS\b/gi, 'EXCEPT')
    .replace(/\bOFFSET\s+(\d+)\s+ROWS?\s+FETCH\s+(?:FIRST|NEXT)\s+(\d+)\s+ROWS?\s+ONLY\b/gi, keep((m, skip, n) => `LIMIT ${n} OFFSET ${skip}`))
    .replace(/\bOFFSET\s+(\d+)\s+ROWS?\b(?!\s+FETCH)/gi, keep((m, skip) => `LIMIT -1 OFFSET ${skip}`))
    .replace(/\bFETCH\s+(?:FIRST|NEXT)\s+(\d+)\s+ROWS?\s+ONLY\b/gi, keep((m, n) => `LIMIT ${n}`))
    .replace(/\bEXTRACT\s*\(\s*(YEAR|MONTH|DAY|HOUR|MINUTE|SECOND)\s+FROM\b/gi, keep((m, part) => `ora_extract('${part.toUpperCase()}',`));
  if (beforeString) out = out.replace(/\b(?:DATE|TIMESTAMP)(\s*)$/i, '$1');
  return out;
}

// The end of the statement that starts at `from` (just after its ';'), or -1
// when it runs to the end. Strings, quoted names and comments are skipped.
export function statementEnd(sql, from = 0) {
  let i = from;
  while (i < sql.length) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? sql.length : nl + 1;
    } else if (c === '/' && sql[i + 1] === '*') {
      const close = sql.indexOf('*/', i + 2);
      i = close < 0 ? sql.length : close + 2;
    } else if (c === "'" || c === '"') {
      i = closeQuote(sql, i);
    } else if (c === ';') {
      return i + 1;
    } else {
      i += 1;
    }
  }
  return -1;
}

// Just past the closing quote of the string or name opened at i ('' / "" escape it).
function closeQuote(sql, i) {
  const q = sql[i];
  let j = i + 1;
  for (;;) {
    const k = sql.indexOf(q, j);
    if (k < 0) return sql.length;
    if (sql[k + 1] === q) j = k + 2;
    else return k + 1;
  }
}

// Leading white space and comments of a statement, skipped.
export function skipComments(sql, i = 0) {
  for (;;) {
    while (i < sql.length && /\s/.test(sql[i])) i += 1;
    if (sql.startsWith('--', i)) {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? sql.length : nl + 1;
    } else if (sql.startsWith('/*', i)) {
      const close = sql.indexOf('*/', i + 2);
      i = close < 0 ? sql.length : close + 2;
    } else {
      return i;
    }
  }
}

export function translate(sql) {
  let out = '';
  let i = 0;
  let atStart = true; // at the start of a statement (only spaces and comments since the last ';')
  let pending = ''; // code not yet rewritten
  const flush = (beforeString = false) => {
    out += code(pending, beforeString);
    pending = '';
  };
  while (i < sql.length) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') {
      flush();
      const nl = sql.indexOf('\n', i);
      const end = nl < 0 ? sql.length : nl;
      out += sql.slice(i, end);
      i = end;
    } else if (c === '/' && sql[i + 1] === '*') {
      flush();
      const close = sql.indexOf('*/', i + 2);
      const end = close < 0 ? sql.length : close + 2;
      out += sql.slice(i, end);
      i = end;
    } else if (c === "'" || c === '"') {
      flush(c === "'");
      const end = closeQuote(sql, i);
      out += c === "'" ? oracleDateLiteral(sql.slice(i, end)) : sql.slice(i, end);
      i = end;
      atStart = false;
    } else if (/\s/.test(c)) {
      pending += c;
      i += 1;
    } else if (c === ';') {
      pending += c;
      i += 1;
      atStart = true;
    } else if (atStart) {
      // The first word of a statement: SQL*Plus commands end at the end of the line.
      const nl = sql.indexOf('\n', i);
      const eol = nl < 0 ? sql.length : nl;
      const line = sql.slice(i, eol);
      let match;
      if (/^\/\s*$/.test(line)) {
        i = eol; // "/": runs the statement before it in SQL*Plus; each one runs here anyway
      } else if ((match = DESC.exec(line))) {
        flush();
        out += describe(match[1]);
        i = eol;
      } else if (SQLPLUS.test(line)) {
        i = eol;
      } else if (SESSION.test(line)) {
        const end = statementEnd(sql, i);
        const stop = end < 0 ? sql.length : end;
        pending += newlines(sql.slice(i, stop));
        i = stop;
      } else {
        atStart = false;
      }
    } else {
      pending += c;
      i += 1;
    }
  }
  flush();
  return out;
}

// A statement that is PL/SQL (Oracle's procedural blocks), which SQLite can't run.
export function isPlsql(statement) {
  const s = statement.trim();
  return (
    /^DECLARE\b/i.test(s) ||
    (/^BEGIN\b/i.test(s) && !/^BEGIN\s*(;|$|TRANSACTION\b|DEFERRED\b|IMMEDIATE\b|EXCLUSIVE\b)/i.test(s)) ||
    /^CREATE\s+(OR\s+REPLACE\s+)?(PROCEDURE|FUNCTION|PACKAGE|TYPE)\b/i.test(s) ||
    /^CREATE\s+(OR\s+REPLACE\s+)?TRIGGER\b[\s\S]*\bFOR\s+EACH\s+ROW\b[\s\S]*\bBEGIN\b[\s\S]*:(NEW|OLD)\b/i.test(s) ||
    /^EXEC(UTE)?\s/i.test(s)
  );
}

// A word on what to do instead, for errors that come from Oracle-only SQL.
export function hintFor(message, statement) {
  if (isPlsql(statement)) return 'PL/SQL (DECLARE, BEGIN … END, procedures) needs a real Oracle database: choose your Oracle connection in Database.';
  if (/no such column: "?rownum/i.test(message)) return 'SQLite has no ROWNUM: use FETCH FIRST n ROWS ONLY (or LIMIT n).';
  if (/\.(NEXTVAL|CURRVAL)\b/i.test(statement) || /^\s*CREATE\s+SEQUENCE/i.test(statement)) return 'Sequences need a real Oracle database. In SQLite, an INTEGER PRIMARY KEY column numbers new rows by itself.';
  if (/^\s*INSERT\s+ALL\b/i.test(statement)) return 'INSERT ALL is Oracle only: in SQLite, one INSERT … VALUES (…), (…) adds several rows.';
  if (/GENERATED\s+(ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY/i.test(statement)) return 'Identity columns are Oracle only: in SQLite, INTEGER PRIMARY KEY numbers new rows by itself.';
  return null;
}

// ---------------------------------------------------------------- dates

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const pad = (n, width = 2) => String(n).padStart(width, '0');

// 'YYYY-MM-DD[ HH:MM:SS]' (or with a T) → a UTC Date standing for that wall-clock time.
// Oracle's usual date text, DD-MON-RR or DD-MON-YYYY ('15-MAR-25', '15-MAR-2025'), as a UTC Date.
const ORACLE_DAY = /^\s*(\d{1,2})-(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)-(\d{2}|\d{4})\s*$/i;
function oracleDay(text) {
  const m = ORACLE_DAY.exec(text);
  if (!m) return null;
  const y = m[3].length === 2 ? (+m[3] >= 50 ? 1900 : 2000) + +m[3] : +m[3];
  const month = MONTHS.findIndex((name) => name.startsWith(m[2].toUpperCase()));
  const d = new Date(Date.UTC(y, month, +m[1]));
  return d.getUTCDate() === +m[1] ? d : null;
}

// '15-MAR-2025' in the SQL: Oracle turns it into a date where a date is
// needed (an insert into a DATE column, a comparison with one). Here it
// becomes '2025-03-15', so it sorts, compares and formats as a date.
export function oracleDateLiteral(literal) {
  const d = oracleDay(literal.slice(1, -1));
  return d ? `'${dateText(d, false)}'` : literal;
}

function parseDate(value) {
  if (value === null || value === undefined) return null;
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*Z?\s*$/i.exec(String(value));
  if (!m) return oracleDay(String(value));
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateText(d, withTime) {
  const day = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (!withTime) return day;
  return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

// A date's text as SQLite keeps it: with the time only when it has one.
const asDate = (d) => dateText(d, d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds());

function now() {
  const t = new Date();
  return new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds()));
}

// Format models: YYYY YY RRRR RR MM MON MONTH DD DY DAY D DDD HH24 HH12 HH MI SS AM PM Q, FM, "text".
const TOKENS = /^(YYYY|RRRR|YYY|YY|RR|Y|MONTH|MON|MM|DDD|DD|DAY|DY|D|HH24|HH12|HH|MI|SS|AM|PM|A\.M\.|P\.M\.|Q|FM)/i;

function cased(word, model) {
  if (model === model.toUpperCase()) return word.toUpperCase();
  if (model[0] === model[0].toUpperCase()) return word[0].toUpperCase() + word.slice(1).toLowerCase();
  return word.toLowerCase();
}

function formatDate(d, format) {
  let out = '';
  let fill = true; // without FM, names are padded and numbers keep their zeros
  let i = 0;
  while (i < format.length) {
    if (format[i] === '"') {
      const close = format.indexOf('"', i + 1);
      out += format.slice(i + 1, close < 0 ? format.length : close);
      i = close < 0 ? format.length : close + 1;
      continue;
    }
    const m = TOKENS.exec(format.slice(i));
    if (!m) {
      out += format[i];
      i += 1;
      continue;
    }
    const t = m[1];
    const T = t.toUpperCase();
    i += t.length;
    const num = (n, width) => (fill ? pad(n, width) : String(n));
    const hours = d.getUTCHours();
    switch (T) {
      case 'FM': fill = !fill; break;
      case 'YYYY': case 'RRRR': out += pad(d.getUTCFullYear(), 4); break;
      case 'YYY': out += pad(d.getUTCFullYear() % 1000, 3); break;
      case 'YY': case 'RR': out += pad(d.getUTCFullYear() % 100); break;
      case 'Y': out += String(d.getUTCFullYear() % 10); break;
      case 'MM': out += num(d.getUTCMonth() + 1, 2); break;
      case 'MON': out += cased(MONTHS[d.getUTCMonth()].slice(0, 3), t); break;
      case 'MONTH': {
        const name = cased(MONTHS[d.getUTCMonth()], t);
        out += fill ? name.padEnd(9) : name;
        break;
      }
      case 'DD': out += num(d.getUTCDate(), 2); break;
      case 'DDD': {
        const start = Date.UTC(d.getUTCFullYear(), 0, 1);
        out += num(Math.floor((d.getTime() - start) / 86400000) + 1, 3);
        break;
      }
      case 'D': out += String(d.getUTCDay() + 1); break;
      case 'DY': out += cased(DAYS[d.getUTCDay()].slice(0, 3), t); break;
      case 'DAY': {
        const name = cased(DAYS[d.getUTCDay()], t);
        out += fill ? name.padEnd(9) : name;
        break;
      }
      case 'HH24': out += num(hours, 2); break;
      case 'HH': case 'HH12': out += num(hours % 12 || 12, 2); break;
      case 'MI': out += num(d.getUTCMinutes(), 2); break;
      case 'SS': out += num(d.getUTCSeconds(), 2); break;
      case 'AM': case 'PM': out += cased(hours < 12 ? 'AM' : 'PM', t); break;
      case 'A.M.': case 'P.M.': out += cased(hours < 12 ? 'A.M.' : 'P.M.', t); break;
      case 'Q': out += String(Math.floor(d.getUTCMonth() / 3) + 1); break;
      default: break;
    }
  }
  return out;
}

function parseWithFormat(text, format) {
  const parts = { year: 2000, month: 1, day: 1, hour: 0, minute: 0, second: 0, pm: null };
  let s = String(text).trim();
  let i = 0;
  const number = (max) => {
    const m = new RegExp(`^\\d{1,${max}}`).exec(s);
    if (!m) throw new Error(`"${text}" doesn't match the format "${format}".`);
    s = s.slice(m[0].length);
    return +m[0];
  };
  const name = (list, short) => {
    const upper = s.toUpperCase();
    const index = list.findIndex((n) => upper.startsWith(short ? n.slice(0, 3) : n));
    const found = index >= 0 ? index : list.findIndex((n) => upper.startsWith(n.slice(0, 3)));
    if (found < 0) throw new Error(`"${text}" doesn't match the format "${format}".`);
    s = s.slice(upper.startsWith(list[found]) ? list[found].length : 3);
    return found;
  };
  while (i < format.length) {
    if (format[i] === '"') {
      const close = format.indexOf('"', i + 1);
      const literal = format.slice(i + 1, close < 0 ? format.length : close);
      if (s.startsWith(literal)) s = s.slice(literal.length);
      i = close < 0 ? format.length : close + 1;
      continue;
    }
    const m = TOKENS.exec(format.slice(i));
    if (!m) {
      if (s && !/[0-9A-Za-z]/.test(s[0])) s = s.slice(1);
      i += 1;
      continue;
    }
    const T = m[1].toUpperCase();
    i += m[1].length;
    switch (T) {
      case 'YYYY': case 'RRRR': parts.year = number(4); break;
      case 'YY': case 'RR': {
        const y = number(2);
        parts.year = T === 'RR' && y >= 50 ? 1900 + y : 2000 + y;
        break;
      }
      case 'MM': parts.month = number(2); break;
      case 'MON': case 'MONTH': parts.month = name(MONTHS, T === 'MON') + 1; break;
      case 'DD': parts.day = number(2); break;
      case 'DY': case 'DAY': name(DAYS, T === 'DY'); break;
      case 'HH24': case 'HH': case 'HH12': parts.hour = number(2); break;
      case 'MI': parts.minute = number(2); break;
      case 'SS': parts.second = number(2); break;
      case 'AM': case 'PM': case 'A.M.': case 'P.M.': {
        const pm = /^P\.?M\.?/i.exec(s);
        const am = /^A\.?M\.?/i.exec(s);
        if (pm) { parts.pm = true; s = s.slice(pm[0].length); }
        else if (am) { parts.pm = false; s = s.slice(am[0].length); }
        break;
      }
      default: break;
    }
  }
  if (parts.pm === true && parts.hour < 12) parts.hour += 12;
  if (parts.pm === false && parts.hour === 12) parts.hour = 0;
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second));
  if (d.getUTCMonth() !== parts.month - 1 || d.getUTCDate() !== parts.day) throw new Error(`"${text}" isn't a valid date.`);
  return d;
}

function toDate(text, format) {
  if (text === null || text === undefined || text === '') return null;
  if (format) return asDate(parseWithFormat(text, String(format)));
  const iso = parseDate(text);
  if (iso) return asDate(iso);
  // Oracle's usual default: DD-MON-RR (31-JAN-24) or DD-MON-YYYY.
  if (/^\s*\d{1,2}-[A-Za-z]{3}-\d{4}\s*$/.test(text)) return asDate(parseWithFormat(text, 'DD-MON-YYYY'));
  if (/^\s*\d{1,2}-[A-Za-z]{3}-\d{2}\s*$/.test(text)) return asDate(parseWithFormat(text, 'DD-MON-RR'));
  throw new Error(`TO_DATE: give the format too, e.g. TO_DATE('${text}', 'DD/MM/YYYY').`);
}

// ---------------------------------------------------------------- numbers

function formatNumber(value, format) {
  let f = format.toUpperCase();
  const fm = f.includes('FM');
  f = f.replace(/FM/g, '');
  const currency = f.includes('$') ? '$' : '';
  f = f.replace(/[$L]/g, '');
  const [intPart, fracPart = ''] = f.split(/[.D]/);
  const decimals = (fracPart.match(/[09]/g) || []).length;
  const intDigits = (intPart.match(/[09]/g) || []).length;
  const zeroFrom = intPart.replace(/[,G]/g, '').indexOf('0');
  const n = Math.abs(Number(value));
  let [whole, frac = ''] = n.toFixed(decimals).split('.');
  if (whole.length > intDigits && !(whole === '0' && intDigits === 0)) return '#'.repeat(format.length + 1);
  if (zeroFrom >= 0) whole = whole.padStart(intDigits - zeroFrom, '0');
  else if (whole === '0' && decimals > 0) whole = '';
  if (/[,G]/.test(intPart)) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let text = currency + whole + (decimals ? `.${frac}` : '');
  text = (Number(value) < 0 ? '-' : fm ? '' : ' ') + text;
  if (!fm) text = text.padStart(intPart.length + (decimals ? decimals + 1 : 0) + 1 + (currency ? 1 : 0));
  return text;
}

function toChar(value, format) {
  if (value === null || value === undefined) return null;
  if (format === undefined || format === null) return String(value);
  const fmt = String(format);
  const date = typeof value === 'string' ? parseDate(value) : null;
  if (date) return formatDate(date, fmt);
  if (typeof value === 'number' || /^\s*-?\d+(\.\d+)?\s*$/.test(String(value))) return formatNumber(value, fmt);
  throw new Error(`TO_CHAR: "${value}" isn't a date or a number.`);
}

function trunc(value, format) {
  if (value === null || value === undefined) return null;
  const date = typeof value === 'string' ? parseDate(value) : null;
  if (date) {
    const f = String(format || 'DD').toUpperCase();
    const y = date.getUTCFullYear();
    const m = date.getUTCMonth();
    if (/^(YYYY|YEAR|YY|Y|RR|RRRR|SYYYY)$/.test(f)) return dateText(new Date(Date.UTC(y, 0, 1)), false);
    if (/^(MM|MON|MONTH|RM)$/.test(f)) return dateText(new Date(Date.UTC(y, m, 1)), false);
    if (f === 'Q') return dateText(new Date(Date.UTC(y, m - (m % 3), 1)), false);
    if (/^(HH|HH12|HH24)$/.test(f)) return dateText(new Date(Date.UTC(y, m, date.getUTCDate(), date.getUTCHours())), true);
    if (f === 'MI') return dateText(new Date(Date.UTC(y, m, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes())), true);
    return dateText(date, false);
  }
  const places = format === undefined || format === null ? 0 : Number(format);
  const factor = 10 ** places;
  return Math.trunc(Number(value) * factor) / factor;
}

function addMonths(value, n) {
  const d = parseDate(value);
  if (!d || n === null || n === undefined) return null;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + Math.trunc(Number(n));
  const lastOfSource = new Date(Date.UTC(y, d.getUTCMonth() + 1, 0)).getUTCDate();
  const lastOfTarget = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const day = d.getUTCDate() === lastOfSource ? lastOfTarget : Math.min(d.getUTCDate(), lastOfTarget);
  return asDate(new Date(Date.UTC(y, m, day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds())));
}

function monthsBetween(a, b) {
  const x = parseDate(a);
  const y = parseDate(b);
  if (!x || !y) return null;
  const last = (d) => d.getUTCDate() === new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const months = (x.getUTCFullYear() - y.getUTCFullYear()) * 12 + (x.getUTCMonth() - y.getUTCMonth());
  if (x.getUTCDate() === y.getUTCDate() || (last(x) && last(y))) return months;
  const seconds = (d) => d.getUTCDate() * 86400 + d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  return months + (seconds(x) - seconds(y)) / (31 * 86400);
}

function lastDay(value) {
  const d = parseDate(value);
  if (!d) return null;
  return asDate(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds())));
}

function extract(part, value) {
  const d = parseDate(value);
  if (!d) return null;
  return { YEAR: d.getUTCFullYear(), MONTH: d.getUTCMonth() + 1, DAY: d.getUTCDate(), HOUR: d.getUTCHours(), MINUTE: d.getUTCMinutes(), SECOND: d.getUTCSeconds() }[part] ?? null;
}

// Oracle's SUBSTR: position 0 counts as 1, a negative one counts from the end.
function substr(text, position, length) {
  if (text === null || text === undefined || position === null) return null;
  const s = String(text);
  let start = Math.trunc(Number(position));
  if (start === 0) start = 1;
  if (start < 0) start = s.length + start + 1;
  if (start < 1 || start > s.length) return null;
  if (length === undefined) return s.slice(start - 1);
  if (length === null || length < 1) return null;
  const out = s.slice(start - 1, start - 1 + Math.trunc(Number(length)));
  return out === '' ? null : out;
}

function instr(text, search, position = 1, occurrence = 1) {
  if (text === null || search === null) return null;
  const s = String(text);
  const t = String(search);
  let count = 0;
  if (position > 0) {
    for (let i = position - 1; i <= s.length - t.length; i += 1) if (s.startsWith(t, i) && ++count === occurrence) return i + 1;
  } else if (position < 0) {
    for (let i = s.length + position; i >= 0; i -= 1) if (s.startsWith(t, i) && ++count === occurrence) return i + 1;
  }
  return 0;
}

const padText = (left) => (text, width, fill = ' ') => {
  if (text === null || width === null) return null;
  const s = String(text);
  const n = Math.trunc(Number(width));
  if (n <= s.length) return s.slice(0, Math.max(n, 0)) || null;
  const filler = String(fill ?? ' ').repeat(n).slice(0, n - s.length);
  return left ? filler + s : s + filler;
};

const initcap = (text) => (text === null ? null : String(text).toLowerCase().replace(/(^|[^a-z0-9])([a-z])/g, (m, a, b) => a + b.toUpperCase()));

// Oracle's NULL rules: any NULL argument gives NULL.
const extreme = (pick) => (args) => (args.some((a) => a === null) ? null : args.reduce((a, b) => (pick(a, b) ? a : b)));

function decode(args) {
  const [value, ...rest] = args;
  for (let i = 0; i + 1 < rest.length; i += 2) {
    const match = rest[i];
    if (value === match || (value === null && match === null) || (value !== null && match !== null && String(value) === String(match))) return rest[i + 1];
  }
  return rest.length % 2 === 1 ? rest[rest.length - 1] : null;
}

// sql.js gives a function as many arguments as it declares: one wrapper per count.
const WITH = {
  2: (f) => function (a, b) { return f([...arguments]); },
  3: (f) => function (a, b, c) { return f([...arguments]); },
  4: (f) => function (a, b, c, d) { return f([...arguments]); },
  5: (f) => function (a, b, c, d, e) { return f([...arguments]); },
  6: (f) => function (a, b, c, d, e, g) { return f([...arguments]); },
  7: (f) => function (a, b, c, d, e, g, h) { return f([...arguments]); },
  8: (f) => function (a, b, c, d, e, g, h, k) { return f([...arguments]); },
  9: (f) => function (a, b, c, d, e, g, h, k, l) { return f([...arguments]); },
  10: (f) => function (a, b, c, d, e, g, h, k, l, m) { return f([...arguments]); },
  11: (f) => function (a, b, c, d, e, g, h, k, l, m, n) { return f([...arguments]); },
  12: (f) => function (a, b, c, d, e, g, h, k, l, m, n, o) { return f([...arguments]); },
};

const FUNCTIONS = [
  // name, implementation (gets an array of arguments), argument counts
  ['ora_sysdate', () => dateText(now(), true), [0]],
  ['ora_extract', ([part, value]) => extract(part, value), [2]],
  ['to_date', ([text, format]) => toDate(text, format), [1, 2]],
  ['to_timestamp', ([text, format]) => toDate(text, format), [1, 2]],
  ['to_char', ([value, format]) => toChar(value, format), [1, 2]],
  ['to_number', ([text]) => (text === null ? null : Number(String(text).replace(/,/g, ''))), [1]],
  ['nvl', ([a, b]) => (a === null ? b : a), [2]],
  ['nvl2', ([a, b, c]) => (a === null ? c : b), [3]],
  ['decode', decode, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]],
  ['mod', ([m, n]) => (m === null || n === null ? null : Number(n) === 0 ? m : Number(m) % Number(n)), [2]],
  ['trunc', ([value, format]) => trunc(value, format), [1, 2]],
  ['add_months', ([value, n]) => addMonths(value, n), [2]],
  ['months_between', ([a, b]) => monthsBetween(a, b), [2]],
  ['last_day', ([value]) => lastDay(value), [1]],
  ['initcap', ([text]) => initcap(text), [1]],
  ['lpad', ([t, w, f]) => padText(true)(t, w, f), [2, 3]],
  ['rpad', ([t, w, f]) => padText(false)(t, w, f), [2, 3]],
  ['instr', ([t, s, p, o]) => instr(t, s, p ?? 1, o ?? 1), [3, 4]],
  ['substr', ([t, p, l]) => substr(t, p, l), [2, 3]],
  ['greatest', extreme((a, b) => a >= b), [2, 3, 4, 5, 6, 7, 8]],
  ['least', extreme((a, b) => a <= b), [2, 3, 4, 5, 6, 7, 8]],
];

// The functions, and Oracle's one-row DUAL table (temporary: never saved in
// the .db file). Again after every export, which reopens the database.
export function addFunctions(db) {
  for (const [name, impl, counts] of FUNCTIONS) {
    for (const count of counts) {
      const fn = count === 0 ? function () { return impl([]); } : count === 1 ? function (a) { return impl([a]); } : WITH[count](impl);
      db.create_function(name, fn);
    }
  }
  db.exec("CREATE TEMP VIEW IF NOT EXISTS dual AS SELECT 'X' AS dummy");
}
