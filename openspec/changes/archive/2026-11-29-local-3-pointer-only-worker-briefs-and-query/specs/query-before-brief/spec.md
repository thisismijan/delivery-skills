# query-before-brief Specification

## Purpose

Before the conductor dispatches a worker, it reads durable run knowledge so
the brief does not rediscover what the resume packet and accepted Lessons
already hold.

## ADDED Requirements

### Requirement: Conductor reads packet and Lessons before dispatch

When a resume packet or accepted Lessons exist for the run, the conductor
SHALL read them before dispatching a worker. A contract suite or trajectory
fixture SHALL be able to prove that those reads occur before the dispatch
invocation. This requirement applies to the conductor only.

#### Scenario: Packet and Lessons are read before dispatch

- **WHEN** a resume packet or accepted Lessons exist for the run and the
  conductor is about to dispatch a worker
- **THEN** those artifacts are read before the dispatch and a contract or
  trajectory check can prove that order

### Requirement: Isolated workers never read the shared ledger for this step

A worker running with `DELIVERY_WORKER_JOURNAL` set SHALL NOT read the shared
run ledger to satisfy query-before-brief.

#### Scenario: Journal workers skip the shared ledger read

- **WHEN** a worker runs with `DELIVERY_WORKER_JOURNAL` set
- **THEN** it does not read the shared ledger for query-before-brief
