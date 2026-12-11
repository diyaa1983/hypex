'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const express = require('express');
const auth = require('../auth');

const router = express.Router();
const STORE = new Map();
const MAX_BYTES = 12 * 1024 * 1024;
const TTL_MS = 10 * 60 * 1000;

function purgeExpired() {
  const now = Date.now();
  for (const [token, row] of STORE.entries()) {
    if (!row || row.expiresAt <= now) {
      STORE.delete(token);
      if (row && row.filePath) {
        try {
          fs.unlinkSync(row.filePath);
        } catch (e) {
          /* ignore */
        }
      }
    }
  }
}

try {
  setInterval(purgeExpired, 60 * 1000).unref();
} catch (e) {
  setInterval(purgeExpired, 60 * 1000);
}

function safeName(raw) {
  const base = String(raw || 'report.xls')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\.+/g, '.')
    .trim()
    .slice(0, 80);
  if (!base) return 'report.xls';
  return /\.xls$/i.test(base) ? base : base + '.xls';
}

function normalizeIp(ip) {
  let s = String(ip || '').trim();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  return s;
}

/** الطلب من نفس جهاز السيرفر (localhost أو static IP الخاص بالجهاز) */
function isSameMachineReq(req) {
  const raw = normalizeIp(req.ip || (req.socket && req.socket.remoteAddress) || '');
  const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '')
    .split(':')[0]
    .trim();

  if (
    raw === '127.0.0.1' ||
    raw === '::1' ||
    raw === '0:0:0:0:0:0:0:1' ||
    /^localhost$/i.test(host) ||
    host === '127.0.0.1'
  ) {
    return true;
  }

  const serverIps = new Set(['127.0.0.1']);
  try {
    const ifaces = os.networkInterfaces() || {};
    Object.keys(ifaces).forEach(function (name) {
      (ifaces[name] || []).forEach(function (info) {
        if (!info || info.internal) return;
        const addr = normalizeIp(info.address);
        if (addr) serverIps.add(addr);
      });
    });
  } catch (e) {
    /* ignore */
  }

  if (raw && serverIps.has(raw)) return true;
  if (host && serverIps.has(host)) return true;
  return false;
}

function findExcelExe() {
  const roots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA,
  ].filter(Boolean);
  const rels = [
    ['Microsoft Office', 'root', 'Office16', 'EXCEL.EXE'],
    ['Microsoft Office', 'root', 'Office15', 'EXCEL.EXE'],
    ['Microsoft Office', 'Office16', 'EXCEL.EXE'],
    ['Microsoft Office', 'Office15', 'EXCEL.EXE'],
    ['Microsoft Office', 'Office14', 'EXCEL.EXE'],
  ];
  for (const root of roots) {
    for (const rel of rels) {
      const p = path.join(root, ...rel);
      try {
        if (fs.existsSync(p)) return p;
      } catch (e) {
        /* ignore */
      }
    }
  }
  return '';
}

function openLocalExcel(filePath) {
  if (process.platform !== 'win32') return false;
  const excel = findExcelExe();
  try {
    if (excel) {
      const child = spawn(excel, [filePath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return true;
    }
    const ps = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-WindowStyle',
        'Hidden',
        '-Command',
        "Start-Process -LiteralPath '" + String(filePath).replace(/'/g, "''") + "'",
      ],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    ps.unref();
    return true;
  } catch (e) {
    console.error('excel local open', e.message || e);
    return false;
  }
}

router.post('/api/excel/open', auth.requireAuth, (req, res) => {
  try {
    purgeExpired();
    const name = safeName(req.body && req.body.name);
    const b64 = String((req.body && req.body.contentBase64) || '').replace(/\s+/g, '');
    if (!b64) {
      return res.status(400).json({ ok: false, error: 'لا يوجد محتوى Excel' });
    }
    let buf;
    try {
      buf = Buffer.from(b64, 'base64');
    } catch (e) {
      return res.status(400).json({ ok: false, error: 'محتوى Excel غير صالح' });
    }
    if (!buf.length) {
      return res.status(400).json({ ok: false, error: 'محتوى Excel فارغ' });
    }
    if (buf.length > MAX_BYTES) {
      return res.status(413).json({ ok: false, error: 'ملف Excel كبير جداً' });
    }

    const token = crypto.randomBytes(16).toString('hex');
    const filePath = path.join(os.tmpdir(), 'hypex-excel-' + token + '.xls');
    fs.writeFileSync(filePath, buf);

    // نفس الجهاز عبر localhost أو static IP الخاص بالسيرفر
    const openedLocally = isSameMachineReq(req) && openLocalExcel(filePath);
    STORE.set(token, {
      name,
      filePath,
      buf,
      expiresAt: Date.now() + TTL_MS,
      userId: Number(req.session && req.session.user && req.session.user.id) || 0,
    });

    res.json({
      ok: true,
      token,
      name,
      openedLocally,
      url: '/api/excel/file/' + token,
    });
  } catch (e) {
    console.error('api/excel/open', e);
    res.status(500).json({ ok: false, error: e.message || 'تعذر فتح Excel' });
  }
});

// بدون جلسة: الرمز العشوائي + انتهاء الصلاحية كافيان حتى يفتح Excel الملف عبر ms-excel:
router.get('/api/excel/file/:token', (req, res) => {
  purgeExpired();
  const token = String(req.params.token || '').replace(/[^a-f0-9]/gi, '');
  const row = STORE.get(token);
  if (!row) {
    return res.status(404).type('text').send('انتهت صلاحية ملف Excel أو غير موجود');
  }
  const inline = String(req.query.disp || 'inline') !== 'attachment';
  res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(row.name)
  );
  res.setHeader('Cache-Control', 'no-store');
  if (row.filePath && fs.existsSync(row.filePath)) {
    return res.sendFile(row.filePath);
  }
  return res.send(row.buf);
});

module.exports = router;