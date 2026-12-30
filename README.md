<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg"><img src="docs/assets/banner-light.svg" width="100%" alt="AI_TOP_100 2026 customer-support agent"></picture>

**English** | [한국어](README.ko.md)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Bun](https://img.shields.io/badge/Bun-000000?style=flat-square&logo=bun&logoColor=white) ![OpenAI](https://img.shields.io/badge/OpenAI-tool%20calling-412991?style=flat-square) ![KakaoTalk](https://img.shields.io/badge/KakaoTalk-bot-FFCD00?style=flat-square&logo=kakaotalk&logoColor=black) ![Cloudflare Tunnel](https://img.shields.io/badge/Cloudflare-Tunnel-F38020?style=flat-square&logo=cloudflare&logoColor=white)

A customer-support agent on KakaoTalk, built solo for the [AI_TOP_100 2026](https://aitop100.org/) online preliminary (31 October 2026). It answers questions for a fictional village's online shop, looks up orders, files requests and hands cases over to a person. I used AI coding tools to build it.

| At a glance | |
|---|---|
| Event | AI_TOP_100 2026, online preliminary, individual entry |
| Channel | KakaoTalk bot (webhook and callback) |
| Model | OpenAI `gpt-4.1-mini` by default, `gpt-4o-mini-transcribe` for voice |
| Runtime | Bun on a local Mac behind a Cloudflare named tunnel |
| Check | 14 of 15 public scenarios passed in a 55-turn simulation |

## How it works

```mermaid
flowchart TD
  U(["Customer on KakaoTalk"]) -->|webhook| S["Bun server<br/>checks the webhook secret, takes message events"]
  S --> P["Prepare the message<br/>text, image or voice"]
  P -->|image| M
  P -->|voice| V["Ask the customer to confirm what was heard"]
  P --> R{"Order task with a fixed flow?"}
  R -->|yes| W["Code-driven workflow<br/>match identity, check ownership,<br/>look up, file the request"]
  R -->|no| M["Model with tool calling<br/>knowledge base and action tools"]
  W <--> A[("Action API")]
  M <--> A
  V --> C["Short answer"]
  W --> C
  M --> C
  C -->|callback| U
```

## Design decisions

- **Most order requests follow fixed code paths,** not the prompt. Order ownership is checked before a request is filed. Not every path asks for a separate confirmation (a price-difference coupon is filed directly), and messages with an image go to the model.
- **The agent is told to report only what the API confirmed,** and not to present a filed request as a finished refund. This is a prompt instruction; the code does not enforce it.
- **Recipient names and addresses are removed** from order and shipment lookups before the model sees them. Payment lookups are not filtered (see limitations).
- **The data reset endpoint is not a tool.** It is left out of the registry.
- **One turn per customer at a time,** with a 43-second budget for each reply.

## Verification

The 15 public scenarios were extended into 55 turns and run against the real action API. 14 passed by the action contract and 1 is still failing. The average reply was 72.2 characters and p95 latency was 926 ms (generation plus action API round trip, excluding KakaoTalk delivery).

## Limitations and lessons

- During judging, some messages arrived in a shape I had not confirmed and the server treated them as attachments, so they were answered with "I can't read the attachment". I should have verified the real incoming shape end to end.
- Payment lookups can pass the payer's name and the last four card digits to the model.
- Nothing in code stops the model from claiming a refund is complete without a refund call.
- Matching a name and the last digits of a phone number is not account authentication.
- Conversation memory is lost when the process restarts, and open questions still depend on the model.

The full retrospective is in [debrief/DEBRIEF_FINAL.md](debrief/DEBRIEF_FINAL.md) (Korean).

## Repository layout

| Path | Contents |
|---|---|
| `agent/` | Agent loop, workflows, action calls, conversation memory, knowledge selection |
| `bot/` | KakaoTalk webhook server, message and attachment handling |
| `debrief/` | Retrospective of the preliminary |

## Not included

Materials provided by the competition (problem statement, source data, documents), the knowledge base built from them, and secrets are not in this repository. It therefore does not run on its own; it is here to show the design and the implementation.
