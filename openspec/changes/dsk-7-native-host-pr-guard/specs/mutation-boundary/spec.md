# Spec Delta

## Purpose

Keep the human-owned merge and close boundary when a host exposes a native pull request tool.

## ADDED Requirements

### Requirement: Native host pull request tools are denied when they close or carry a malformed status
The guard SHALL decide a native host pull request tool call from its structured payload, whatever prefix its tool name carries. It SHALL deny any call that closes, merges, auto-merges, or carries a status it cannot read, with the human-owned merge and close reason. The denied inputs are listed in the scenarios.

#### Scenario: Closing a pull request through the native tool is denied
- **GIVEN** a pre-tool hook payload that invokes the native host pull request tool to set a pull request status to closed
- **WHEN** the mutation guard evaluates the payload
- **THEN** the call is denied with the human-owned merge and close reason

#### Scenario: A malformed status payload is denied
- **GIVEN** a pre-tool hook payload that invokes the native host pull request tool to set a status that is missing, not a string, or not `open`
- **WHEN** the mutation guard evaluates the payload
- **THEN** the call is denied with the human-owned merge and close reason

#### Scenario: An unknown action or unreadable payload is denied
- **GIVEN** a pre-tool hook payload that invokes the native host pull request tool with an unknown action, no action, or an input that is not an object
- **WHEN** the mutation guard evaluates the payload
- **THEN** the call is denied with the human-owned merge and close reason

#### Scenario: Auto-merge through the native tool is denied
- **GIVEN** a pre-tool hook payload that invokes the native host pull request tool to create or update a pull request with an auto-merge request
- **WHEN** the mutation guard evaluates the payload
- **THEN** the call is denied with the human-owned merge and close reason

#### Scenario: A differently spelled, prefixed, or nested request is denied
- **GIVEN** a pre-tool hook payload that closes a pull request through a tool name with another host prefix, with an auto-merge key in camelCase or hyphenated form, with a status or state key in another letter case, with a second state key that is not `open`, or with a merge, close, or state key nested inside another object
- **WHEN** the mutation guard evaluates the payload
- **THEN** the call is denied with the human-owned merge and close reason

### Requirement: Safe native host pull request tool calls are allowed
The guard SHALL allow a native host pull request tool call that creates a pull request, updates a pull request, reads CI status, or sets the status to `open`, unless its title or description credits an AI or tool.

#### Scenario: Create, update, and CI status calls are allowed
- **GIVEN** pre-tool hook payloads that invoke the native host pull request tool to create a pull request, update a pull request, or read CI status, with no attribution in the text
- **WHEN** the mutation guard evaluates each payload
- **THEN** every call is allowed

#### Scenario: Attribution in native pull request text is still denied
- **GIVEN** a pre-tool hook payload that invokes the native host pull request tool to create or update a pull request whose description contains a Co-Authored-By trailer
- **WHEN** the mutation guard evaluates the payload
- **THEN** the call is denied with the attribution reason

#### Scenario: The hook adapter denies a native close payload on every protocol
- **GIVEN** a native close payload sent to the guard command line with the Claude Code, Cursor, or Codex protocol
- **WHEN** the guard command runs
- **THEN** it prints that protocol's deny decision with the human-owned merge and close reason
