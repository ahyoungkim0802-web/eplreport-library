/**
 * EPL 리포트 포인트 프록시 (Cloudflare Workers + KV)
 *
 * 하는 일
 *  - 이용코드(License Key)를 확인하고, 잔여 포인트가 충분할 때만 Claude API를 대신 호출한다.
 *  - 호출이 성공했을 때만 포인트를 차감하고, 차감액과 잔액을 응답에 담아 돌려준다.
 *
 * 필요한 설정 (Cloudflare 대시보드 → Worker → Settings)
 *  - KV 바인딩        : 변수 이름 LICENSES
 *  - Secret           : ANTHROPIC_API_KEY  (Anthropic API 키. CLAUDE_API_KEY 이름도 인식)
 *  - Secret           : ADMIN_SECRET       (이용코드 발급용 관리자 비밀번호, 직접 정함)
 *  - 변수(선택)       : REQUIRE_LICENSE = "true" 로 두면 이용코드 없는 호출을 모두 막는다.
 *                       비워 두면 이용코드 없는 호출은 예전처럼 차감 없이 통과한다. (전환 기간용)
 *  - 변수(선택)       : ALLOWED_ORIGINS = "https://ahyoungkim0802-web.github.io" (쉼표로 여러 개)
 */

const DEFAULT_POINTS = 100000;          // 기본 지급 포인트 (월 39,000원 요금제)
const MAX_TOKENS_CAP = 8192;

// 기능별 차감 포인트. 화면에서 보낸 값을 믿지 않고, 서버가 모델과 max_tokens(출력 한도)로 정한다.
//   haiku · max_tokens 2000 이하   → 100 P  (월말 리포트 AI 텍스트 변환)
//   haiku · max_tokens 4096 이하   → 200 P  (워크시트 간단 생성)
//   haiku · max_tokens 4097 이상   → 400 P  (워크시트 풀세트 생성)
//   sonnet                         → 400 P  (AI 사진 변환)
const ALLOWED_MODELS = /^claude-(haiku-4-5|sonnet-4-6)/i;

function priceFor(model, maxTokens) {
  if (/sonnet/i.test(model || '')) return 400;
  const mt = Number(maxTokens) || 1024;
  if (mt <= 2000) return 100;
  if (mt <= 4096) return 200;
  return 400;
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const allowOrigin = allowed.length === 0 ? '*' : (allowed.includes(origin) ? origin : allowed[0]);
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-License-Key, X-Admin-Secret',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(req, env, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(req, env) },
  });
}

function normKey(k) { return (k || '').trim().toUpperCase(); }
function kvName(k) { return 'lic:' + normKey(k); }

async function getLicense(env, key) {
  if (!normKey(key)) return null;
  const raw = await env.LICENSES.get(kvName(key));
  return raw ? JSON.parse(raw) : null;
}
async function putLicense(env, key, lic) {
  lic.updatedAt = new Date().toISOString();
  await env.LICENSES.put(kvName(key), JSON.stringify(lic));
}

function newKey() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 헷갈리는 글자(0,O,1,I) 제외
  const buf = crypto.getRandomValues(new Uint8Array(12));
  const s = Array.from(buf, b => abc[b % abc.length]).join('');
  return `EPL-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

function isAdmin(req, env) {
  const given = req.headers.get('X-Admin-Secret') || '';
  return !!env.ADMIN_SECRET && given === env.ADMIN_SECRET;
}

// ───────── 관리자 화면 (브라우저에서 <Worker 주소>/admin 으로 연다) ─────────
const ADMIN_PAGE = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EPL 포인트 관리</title><style>
body{font-family:-apple-system,'Pretendard','Malgun Gothic',sans-serif;background:#f4f2ee;color:#23262d;margin:0;padding:28px 16px}
.box{max-width:760px;margin:0 auto 16px;background:#fff;border:1px solid #e2ded6;border-radius:10px;padding:18px 20px}
h1{font-size:20px;margin:0 auto 16px;max-width:760px;color:#1b2a47}h2{font-size:14px;margin:0 0 10px;color:#1b2a47}
label{display:block;font-size:12px;color:#77736b;margin:8px 0 3px}
input{width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #e2ded6;border-radius:7px;font-size:14px}
button{margin-top:12px;padding:10px 16px;border:0;border-radius:7px;background:#1b2a47;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
.row{display:flex;gap:10px}.row>div{flex:1;min-width:0}
#out{font-size:14px;min-height:20px;white-space:pre-wrap;word-break:break-all}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:7px 6px;border-bottom:1px solid #eee}
td.k{font-family:monospace}.off{color:#b4443c}
</style></head><body>
<h1>EPL 포인트 관리</h1>
<div class="box"><h2>관리자 비밀번호</h2><input id="sec" type="password" placeholder="ADMIN_SECRET" autocomplete="off"></div>
<div class="box"><h2>이용코드 발급</h2>
<div class="row"><div><label>학원 이름</label><input id="name"></div><div><label>지급 포인트</label><input id="pts" type="number" value="100000"></div></div>
<button onclick="issue()">발급</button></div>
<div class="box"><h2>충전 · 정지</h2>
<div class="row"><div><label>이용코드</label><input id="tkey" placeholder="EPL-XXXX-XXXX-XXXX"></div><div><label>더할 포인트</label><input id="tpts" type="number" value="100000"></div></div>
<button onclick="topup('add')">포인트 더하기</button> <button onclick="topup('set')">이 값으로 맞추기</button> <button onclick="setActive(false)">이용 정지</button> <button onclick="setActive(true)">정지 해제</button></div>
<div class="box"><h2>결과</h2><div id="out">–</div></div>
<div class="box"><h2>이용코드 목록</h2><button style="margin:0 0 10px" onclick="list()">목록 새로고침</button>
<table><thead><tr><th>학원</th><th>이용코드</th><th>남은 포인트</th><th>사용</th><th>상태</th></tr></thead><tbody id="rows"></tbody></table></div>
<script>
const $=id=>document.getElementById(id);
async function call(path,method,body){
  const r=await fetch(path,{method,headers:{'Content-Type':'application/json','X-Admin-Secret':$('sec').value},body:body?JSON.stringify(body):undefined});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||d.error){$('out').textContent='오류: '+((d.error&&d.error.message)||r.status);return null}
  return d;
}
const fmt=n=>Number(n||0).toLocaleString('ko-KR')+' P';
async function issue(){const d=await call('/admin/issue','POST',{name:$('name').value,points:+$('pts').value});
  if(d){$('out').textContent='발급 완료\\n학원: '+d.name+'\\n이용코드: '+d.key+'\\n포인트: '+fmt(d.points);$('tkey').value=d.key;list()}}
async function topup(mode){const d=await call('/admin/topup','POST',{key:$('tkey').value,points:+$('tpts').value,mode});
  if(d){$('out').textContent='처리 완료\\n이용코드: '+d.key+'\\n남은 포인트: '+fmt(d.points);list()}}
async function setActive(on){const d=await call('/admin/topup','POST',{key:$('tkey').value,points:0,mode:'add',active:on});
  if(d){$('out').textContent=(on?'정지 해제':'이용 정지')+' 완료\\n이용코드: '+d.key;list()}}
async function list(){const d=await call('/admin/list','GET');if(!d)return;const tb=$('rows');tb.textContent='';
  d.licenses.forEach(l=>{const tr=document.createElement('tr');
    [[l.name||''],[l.key,'k'],[fmt(l.points)],[fmt(l.used)],[l.active===false?'정지':'사용 중',l.active===false?'off':'']].forEach(([t,c])=>{const td=document.createElement('td');td.textContent=t;if(c)td.className=c;tr.appendChild(td)});
    tb.appendChild(tr)})}
</script></body></html>`;

// ───────── 관리자: 이용코드 발급 / 충전 / 목록 ─────────
async function handleAdmin(req, env, path) {
  if (!isAdmin(req, env)) return json(req, env, 401, { error: { type: 'unauthorized', message: '관리자 비밀번호가 맞지 않습니다.' } });

  if (path === '/admin/issue' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const key = normKey(b.key) || newKey();
    if (await getLicense(env, key)) return json(req, env, 409, { error: { type: 'exists', message: '이미 있는 이용코드입니다.' } });
    const points = Number.isFinite(+b.points) ? Math.max(0, Math.floor(+b.points)) : DEFAULT_POINTS;
    const lic = { name: String(b.name || '').slice(0, 80), points, used: 0, active: true, createdAt: new Date().toISOString() };
    await putLicense(env, key, lic);
    return json(req, env, 200, { key, ...lic });
  }

  if (path === '/admin/topup' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const lic = await getLicense(env, b.key);
    if (!lic) return json(req, env, 404, { error: { type: 'not_found', message: '없는 이용코드입니다.' } });
    const pts = Math.floor(+b.points);
    if (!Number.isFinite(pts)) return json(req, env, 400, { error: { type: 'bad_request', message: 'points 값을 숫자로 넣어 주세요.' } });
    lic.points = b.mode === 'set' ? Math.max(0, pts) : Math.max(0, lic.points + pts);   // 기본은 더하기
    if (typeof b.active === 'boolean') lic.active = b.active;
    await putLicense(env, b.key, lic);
    return json(req, env, 200, { key: normKey(b.key), ...lic });
  }

  if (path === '/admin/list' && req.method === 'GET') {
    const out = [];
    let cursor;
    do {
      const page = await env.LICENSES.list({ prefix: 'lic:', cursor });
      for (const k of page.keys) {
        const lic = JSON.parse((await env.LICENSES.get(k.name)) || '{}');
        out.push({ key: k.name.slice(4), ...lic });
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return json(req, env, 200, { licenses: out });
  }

  return json(req, env, 404, { error: { type: 'not_found', message: '없는 관리자 주소입니다.' } });
}

// ───────── 잔액 조회 ─────────
async function handleBalance(req, env) {
  const key = req.headers.get('X-License-Key');
  const lic = await getLicense(env, key);
  if (!lic || lic.active === false) return json(req, env, 401, { error: { type: 'invalid_license', message: '이용코드를 확인할 수 없습니다.' } });
  return json(req, env, 200, { points: lic.points, name: lic.name || '', prices: { text: 100, quick: 200, full: 400, photo: 400 } });
}

// ───────── AI 호출 (차감 포함) ─────────
async function handleAI(req, env) {
  let body;
  try { body = await req.json(); } catch (e) { return json(req, env, 400, { error: { type: 'bad_request', message: '요청 형식이 올바르지 않습니다.' } }); }

  const key = req.headers.get('X-License-Key');
  const requireLicense = String(env.REQUIRE_LICENSE || '').toLowerCase() === 'true';
  let lic = null, cost = 0;

  if (normKey(key)) {
    lic = await getLicense(env, key);
    if (!lic || lic.active === false) return json(req, env, 401, { error: { type: 'invalid_license', message: '이용코드를 확인할 수 없습니다. 설정에서 이용코드를 다시 확인해 주세요.' } });
    if (!ALLOWED_MODELS.test(body.model || '')) return json(req, env, 400, { error: { type: 'bad_model', message: '허용되지 않은 모델입니다.' } });
    if (body.max_tokens > MAX_TOKENS_CAP) body.max_tokens = MAX_TOKENS_CAP;
    cost = priceFor(body.model, body.max_tokens);
    if (lic.points < cost) {
      return json(req, env, 402, {
        error: { type: 'insufficient_points', message: `포인트가 부족합니다. (필요 ${cost} P, 남은 포인트 ${lic.points} P) 충전 또는 구독 갱신 후 이용해 주세요.` },
        _points: { charged: 0, remaining: lic.points, cost },
      });
    }
  } else if (requireLicense) {
    return json(req, env, 401, { error: { type: 'license_required', message: '이용코드가 필요합니다. 설정에서 이용코드를 입력해 주세요.' } });
  }

  if (body.max_tokens > MAX_TOKENS_CAP) body.max_tokens = MAX_TOKENS_CAP;

  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY || env.CLAUDE_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
  });
  const data = await upstream.json().catch(() => ({ error: { type: 'upstream', message: 'AI 서버 응답을 읽지 못했습니다.' } }));

  // 성공했을 때만 차감한다. 실패한 호출은 포인트를 쓰지 않는다.
  if (lic && upstream.ok && !data.error) {
    const fresh = (await getLicense(env, key)) || lic;     // 그 사이 바뀐 잔액 반영
    fresh.points = Math.max(0, fresh.points - cost);
    fresh.used = (fresh.used || 0) + cost;
    fresh.lastUsedAt = new Date().toISOString();
    await putLicense(env, key, fresh);
    data._points = { charged: cost, remaining: fresh.points, cost };
  } else if (lic) {
    data._points = { charged: 0, remaining: lic.points, cost };
  }

  return json(req, env, upstream.status, data);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
    try {
      if (path === '/admin' && req.method === 'GET') return new Response(ADMIN_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      if (path.startsWith('/admin/')) return await handleAdmin(req, env, path);
      if (path === '/balance' && req.method === 'GET') return await handleBalance(req, env);
      if (req.method === 'POST') return await handleAI(req, env);
      return json(req, env, 200, { ok: true, service: 'epl-report points proxy' });
    } catch (e) {
      return json(req, env, 500, { error: { type: 'server_error', message: String((e && e.message) || e) } });
    }
  },
};

