# 포인트 프록시 설치 안내

`points-proxy.js`는 이용코드(License Key)를 확인하고 포인트를 차감하는 Cloudflare Worker입니다.
리포트 도구(index.html)는 **설정에 이용코드를 넣었을 때만** 이 서버를 사용합니다.
이용코드를 넣지 않으면 예전 방식 그대로 동작합니다.

## 포인트 규칙

| 도구 | 기능 | 차감 |
|---|---|---|
| 월말 리포트 | AI 텍스트 변환 (AI로 다듬기) | 100 P |
| 워크시트 빌더 | 간단 생성 (문제 5개 이하) | 200 P |
| 워크시트 빌더 | 풀세트 생성 (문제 6개 이상) | 400 P |
| 공통 | AI 사진 변환 (sonnet) | 400 P |
| 공통 | 직접 수정 · 인쇄 · 저장 | 0 P |

서버는 모델과 출력 한도(max_tokens)로 차감액을 정합니다.
haiku 2000 이하 = 100 P, 4096 이하 = 200 P, 그 이상 = 400 P, sonnet = 400 P.
같은 이용코드를 여러 도구에 넣으면 포인트 지갑 하나를 함께 씁니다.

- 기본 지급: 100,000 P
- AI 호출이 실패하면 차감하지 않습니다.

## 설치 순서 (Cloudflare 대시보드)

1. Workers & Pages → Create → Worker 를 만들고 이름을 정합니다. (예: `epl-points`)
2. 코드 편집 화면에 `points-proxy.js` 내용을 통째로 붙여 넣고 Deploy 합니다.
3. KV 저장소 `epl-licenses` 는 이미 만들어져 있습니다.
4. Worker → Settings → Bindings → Add → KV namespace
   - Variable name: `LICENSES`
   - KV namespace: 3번에서 만든 것
5. Worker → Settings → Variables and Secrets 에 아래를 추가합니다.
   - Secret `ANTHROPIC_API_KEY` : Anthropic API 키
   - Secret `ADMIN_SECRET` : 이용코드 발급용 관리자 비밀번호 (직접 정함, 길게)
   - (선택) Text `ALLOWED_ORIGINS` : `https://ahyoungkim0802-web.github.io`
   - (선택) Text `REQUIRE_LICENSE` : `true` — 이용코드 없는 호출을 모두 막습니다.
6. Worker 주소(`https://epl-points.<계정>.workers.dev`)를 적어 둡니다.

## 이용코드 발급 · 충전 (브라우저)

브라우저에서 `https://<Worker 주소>/admin` 을 엽니다.
관리자 비밀번호(ADMIN_SECRET)를 넣고, 학원 이름을 적은 뒤 "발급"을 누르면
이용코드(`EPL-XXXX-XXXX-XXXX`)가 100,000 P로 만들어집니다.
같은 화면에서 충전, 이용 정지, 전체 목록 조회를 할 수 있습니다.

## 리포트 도구에 연결

관리자로 로그인 → ⚙️ 설정 → 💳 포인트 이용코드
- 이용코드: 발급받은 `EPL-XXXX-XXXX-XXXX`
- 포인트 서버 주소: Worker 주소

저장하면 상단에 "남은 포인트"가 표시되고, 같은 학원의 다른 기기에도 반영됩니다.

## 알아 둘 점

- 잔액은 Cloudflare KV에 저장됩니다. 같은 이용코드로 여러 사람이 정확히 같은 순간에 누르면
  차감이 한 번 덜 될 수 있습니다. 학원 한 곳이 쓰는 규모에서는 드문 일입니다.
- 포인트 금액을 바꾸려면 `points-proxy.js`의 `PRICE_TABLE`과 index.html의 `AI_COST`를 함께 고칩니다.
