# note-publication

## Purpose

Refuses note bodies outside the review directory or that look secret-bearing, and routes every publisher through that check.

## Requirements

### Requirement: Notes publish only from the review directory
Publication SHALL be refused unless the body resolves to a path under `.review/`, and every note publisher SHALL use this check before any network call.

#### Scenario: Body outside the review directory
- **WHEN** the body path is outside `.review/`, uses traversal, is absolute elsewhere, or resolves through a symlink to outside
- **THEN** publication is refused

#### Scenario: Body inside the review directory
- **WHEN** the body is under `.review/` with a safe name and clean content
- **THEN** publication is allowed

### Requirement: Secret-bearing bodies are refused
Publication SHALL be refused when the file name or the content looks secret-bearing.

#### Scenario: Secret-bearing name
- **WHEN** the file name is `.env`, a `.pem` file, a `.key` file, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, or `credentials*`
- **THEN** publication is refused

#### Scenario: Token file name
- **WHEN** the file name is `token` or `jira-token`, bare or with one extension other than `.md`
- **THEN** publication is refused

#### Scenario: Token-named review note
- **WHEN** the file name is `token.md` or `jira-token.md`
- **THEN** the name check allows publication

#### Scenario: Secret-like content
- **WHEN** the content contains a private key header, an `sk-` key, or a known token
- **AND** known tokens are GitLab tokens (`glpat-`, `glrt-`, `gloas-`, `glcbt-`) and GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`)
- **AND** known tokens also include Atlassian or Jira API tokens (`ATATT3x...`)
- **THEN** publication is refused

#### Scenario: Token prefix in normal text
- **WHEN** the content names a newer GitLab or GitHub prefix without a realistic token length, such as `ghs_config`
- **THEN** the content check allows publication

#### Scenario: Publisher checks before posting
- **WHEN** a note publisher is invoked with a refused body
- **THEN** no network call is made
