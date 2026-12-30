<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg"><img src="docs/assets/banner-light.svg" width="100%" alt="AI_TOP_100 2026 customer-support agent"></picture>

[English](README.md) | **한국어**

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Bun](https://img.shields.io/badge/Bun-000000?style=flat-square&logo=bun&logoColor=white) ![OpenAI](https://img.shields.io/badge/OpenAI-tool%20calling-412991?style=flat-square) ![KakaoTalk](https://img.shields.io/badge/KakaoTalk-bot-FFCD00?style=flat-square&logo=kakaotalk&logoColor=black) ![Cloudflare Tunnel](https://img.shields.io/badge/Cloudflare-Tunnel-F38020?style=flat-square&logo=cloudflare&logoColor=white)

[AI_TOP_100 2026](https://aitop100.org/) 온라인 예선(2026-10-31)에 혼자 참가해 만든 카카오톡 고객 상담 에이전트입니다. 가상 마을 온라인몰의 문의에 답하고, 주문을 조회하고, 요청을 접수하고, 필요하면 담당자에게 넘깁니다. 구현에는 AI 코딩 도구를 활용했습니다.

| 개요 | |
|---|---|
| 대회 | AI_TOP_100 2026 온라인 예선, 개인 참가 |
| 채널 | 카카오톡 봇(웹훅과 콜백) |
| 모델 | 기본 OpenAI `gpt-4.1-mini`, 음성 받아쓰기 `gpt-4o-mini-transcribe` |
| 실행 환경 | 로컬 Mac의 Bun 서버, Cloudflare named tunnel |
| 검증 | 공개 시나리오 15개 중 14개 통과(55턴 시뮬레이션) |

## 동작 방식

```mermaid
flowchart TD
  U(["카카오톡 고객"]) -->|webhook| S["Bun 서버<br/>웹훅 비밀값 확인, 메시지 이벤트만 처리"]
  S --> P["메시지 준비<br/>글, 이미지, 음성"]
  P -->|이미지| M
  P -->|음성| V["알아들은 내용이 맞는지 되묻기"]
  P --> R{"순서가 정해진 주문 업무인가?"}
  R -->|예| W["코드로 고정한 업무 흐름<br/>본인 대조, 주문 귀속 확인,<br/>조회, 접수"]
  R -->|아니요| M["모델 tool calling<br/>지식베이스와 액션 도구"]
  W <--> A[("액션 API")]
  M <--> A
  V --> C["짧은 답변"]
  W --> C
  M --> C
  C -->|callback| U
```

## 설계 판단

- **주문 요청은 대부분 코드로 고정한 경로를 따릅니다.** 접수 전에 주문 귀속을 확인합니다. 다만 모든 경로가 별도 확인을 받지는 않고(차액 보상 쿠폰은 바로 접수), 이미지가 있는 메시지는 모델이 처리합니다.
- **API가 확인한 것만 안내하고** 접수를 환불 완료처럼 말하지 않도록 지시했습니다. 프롬프트 지시이며 코드로 강제하지는 않습니다.
- **주문·배송 조회 결과에서 수령인 이름과 주소는 빼고** 모델에 넘깁니다. 결제 조회 결과는 거르지 않습니다(한계 참고).
- **데이터 초기화 API는 도구에서 뺐습니다.**
- **한 고객의 문의는 한 번에 하나씩** 처리하며, 답변마다 43초 제한을 둡니다.

## 검증

공개 시나리오 15개를 55턴의 대화로 늘려 실제 액션 API에 검사했습니다. 액션 계약 기준으로 14개가 통과했고 1개는 실패로 남았습니다. 평균 응답 길이는 72.2자, p95는 926ms였습니다(응답 생성과 액션 API 왕복 기준, 카카오 전송 시간 제외).

## 한계와 배운 점

- 심사 때 일부 문의가 확인해 두지 않은 형태로 들어와 첨부로 판단했고, "첨부 메시지는 확인하기 어렵습니다"라고 답했습니다. 실제 들어오는 형태를 처음부터 끝까지 확인했어야 했습니다.
- 결제 조회 결과의 결제자 이름과 카드 끝 네 자리가 모델에 전달될 수 있습니다.
- 환불 호출 없이 모델이 완료됐다고 말하는 것을 코드가 막지 않습니다.
- 성함과 연락처 뒷자리 대조는 계정 인증이 아닙니다.
- 대화 기억은 프로세스가 재시작되면 사라지고, 일반 문의의 답은 모델에 의존합니다.

전체 회고는 [debrief/DEBRIEF_FINAL.md](debrief/DEBRIEF_FINAL.md)에 있습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `agent/` | 에이전트 루프, 업무 흐름, 액션 호출, 대화 기억, 지식 선택 |
| `bot/` | 카카오톡 웹훅 서버, 메시지·첨부 처리 |
| `debrief/` | 예선 회고 |

## 포함하지 않은 것

대회에서 제공한 자료(문제, 원천 데이터, 문서)와 그것으로 만든 지식베이스, 비밀 설정은 넣지 않았습니다. 그래서 이 저장소만으로는 실행되지 않으며, 설계와 구현을 보여 주기 위한 것입니다.
