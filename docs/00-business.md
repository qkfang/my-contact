# Business

## Vision

- One private place to remember the people you know, how you know them and your history with them.

## Problem

- Details, history and connections about people are scattered and easy to forget.

## Users

| User | Needs | Pain today |
| --- | --- | --- |
| Owner | Find a contact fast; see all past history in one place | Information is scattered and forgotten |
| Invited person | The same, with their own private data | Information is scattered and forgotten |

## Goals

| ID | Goal | Success measure | Target |
| --- | --- | --- | --- |
| G1 | Keep every contact in one place | The contact needed is found fast | TBC |
| G2 | Stay in touch | All past history is seen in one place | TBC |
| G3 | Let AI agents help | Owner's judgement from using it | TBC |
| G4 | Keep data private | TBC | TBC |

## User journeys

- User: has existing contacts → imports them → has them all in one place.
- User: needs a person → searches → opens their details and history.
- User: checks today → sees birthdays and reminders → gets in touch.
- User: asks an AI agent about a person → gets the answer (TBC).

## Business requirements

| ID | Requirement | Goal | Priority |
| --- | --- | --- | --- |
| B1 | Record, find and update people and their details | G1 | Must |
| B2 | Bring contacts in from other sources and take them out | G1 | Must |
| B3 | Each user sees only their own data; only invited people can use it | G4 | Must |
| B4 | Remind the user of birthdays and people to contact | G2 | Must |
| B5 | See past conversations and activity per person (TBC) | G2 | Should |
| B6 | Record how people are connected (TBC) | G1 | Should |
| B7 | Find and merge duplicates, and recover deleted people (TBC) | G1 | Should |
| B8 | Keep photos and files, and recognise who is in a photo (TBC) | G1 | Should |
| B9 | Let the user's AI agents read and update data, with permission (TBC) | G3 | Should |

## Scope

- In: B1 to B9.
- Out: TBC

## Constraints and assumptions

- For the owner and a few invited people, not the public.
- Running cost should suit personal use (TBC).
- Data is about other people, including face descriptions, and needs care (TBC).

## Risks

| Risk | Response |
| --- | --- |
| Personal data about others is exposed | Private, invited-only access |
| A face is matched to the wrong person (TBC) | Show confidence; let the user correct it |
| Data read by an AI agent goes to an outside AI service (TBC) | User grants and revokes access |
| Data is lost (TBC) | Keep it recoverable and exportable |

## Open questions

- What are the success targets? Owner
- What is out of scope? Owner
- Are B5 to B9 agreed requirements? Owner
