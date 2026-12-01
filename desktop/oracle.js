// Oracle connections for the SQL workspace (src/sql/oracle.js): the app keeps
// them, passwords encrypted by the operating system (a store of their own,
// which the page's secure.get can't read), and sends the page's SQL to the
// database's ORDS REST-Enabled SQL address. The page gets the connections
// without their passwords, and ORDS's answers.
//
// Requests go only to the address saved with the connection: https, or http
// on this computer (127.0.0.1 / localhost).

const crypto = require('crypto');

const KEY = 'oracle.connections';
const MAX_ANSWER = 32 * 1024 * 1024;
const RUN_TIMEOUT = 5 * 60 * 1000;
const TEST_SQL = JSON.stringify({ statementText: 'SELECT USER FROM dual', limit: 1 });

function checkUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error('That isn’t a web address.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Use the https:// address.');
  if (!/\/_\/sql$/.test(url.pathname) || url.search || url.hash || url.username || url.password) {
    throw new Error('That isn’t a REST-Enabled SQL address (…/ords/<user>/_/sql).');
  }
  return url.toString();
}

const text = (value, max) => {
  const s = String(value ?? '').trim();
  if (!s || s.length > max) throw new Error('A field is empty or too long.');
  return s;
};

function createOracle({ store, fetch }) {
  // Where the operating system can't encrypt (Linux without a keyring), the
  // connections are kept only until Tandem closes.
  let memory = null;
  const all = () => {
    if (memory) return memory;
    try {
      const list = JSON.parse(store.get(KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  // Returns whether it is kept after Tandem closes.
  const keep = (list) => {
    if (store.set(KEY, list.length ? JSON.stringify(list) : null)) {
      memory = null;
      return true;
    }
    memory = list;
    return false;
  };
  const visible = ({ id, name, url, user }) => ({ id, name, url, user });

  async function post(connection, body, timeout) {
    const auth = Buffer.from(`${connection.user}:${connection.password}`).toString('base64');
    let res;
    try {
      res = await fetch(connection.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Basic ${auth}`, accept: 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      const host = new URL(connection.url).host;
      const why = e?.name === 'TimeoutError' ? 'no answer in time' : e?.cause?.message || e?.message || 'no answer';
      throw new Error(`Couldn't reach ${host} (${why}).`);
    }
    const answer = await res.text();
    if (answer.length > MAX_ANSWER) throw new Error('Oracle’s answer is too large: ask for fewer rows.');
    return { status: res.status, text: answer };
  }

  return {
    list: () => all().map(visible),

    // Tries the connection; keeps it only when Oracle lets the user in.
    async save(fields = {}) {
      const list = all();
      const old = fields.id ? list.find((c) => c.id === fields.id) : null;
      if (fields.id && !old) throw new Error('That connection isn’t on this computer any more.');
      const connection = {
        id: old?.id || crypto.randomUUID(),
        name: text(fields.name, 200),
        url: checkUrl(fields.url),
        user: text(fields.user, 128),
        password: fields.password ? String(fields.password) : old?.password,
      };
      if (!connection.password) throw new Error('Enter the password.');
      if (connection.password.length > 1024) throw new Error('That password is too long.');
      const { status, text: answer } = await post(connection, TEST_SQL, 30 * 1000);
      let ok = status === 200;
      if (ok) {
        try {
          ok = Array.isArray(JSON.parse(answer).items);
        } catch {
          ok = false;
        }
      }
      if (!ok) return { ok: false, status, text: answer.slice(0, 4000) };
      const remembered = keep([...list.filter((c) => c.id !== connection.id), connection]);
      return { ok: true, remembered, connection: visible(connection), status, text: answer };
    },

    remove(id) {
      keep(all().filter((c) => c.id !== id));
      return { ok: true };
    },

    async run(id, body) {
      const connection = all().find((c) => c.id === id);
      if (!connection) throw new Error('That Oracle connection isn’t on this computer any more.');
      if (typeof body !== 'string' || body.length > 4 * 1024 * 1024) throw new Error('That SQL is too long.');
      return post(connection, body, RUN_TIMEOUT);
    },
  };
}

module.exports = { createOracle, checkUrl };
