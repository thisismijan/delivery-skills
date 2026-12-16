# Spec Delta

## Purpose

Let delivery start from a workspace folder that holds several repositories, or from outside any repository, and still end up working in exactly the repository the operator chose.

## ADDED Requirements

### Requirement: Delivery resolves the target repository before any repository-scoped check
When the session directory is a work tree root, or a subdirectory of one that holds no other repository, workspace resolution SHALL select that work tree's root without a question. Otherwise it SHALL list the git repositories found under the session directory (the enclosing work tree first), SHALL ask one question to pick the target, and SHALL report that no repository-scoped check or change happens before the answer. It SHALL NOT write any file or clone any repository.

#### Scenario: A workspace root with several repositories lists them and asks once
- **GIVEN** a session directory that is not inside a git work tree and holds one repository directly under it and one repository one level further down
- **WHEN** workspace resolution runs for that directory
- **THEN** it lists both repositories by name and absolute path in a stable order, asks one question to pick the target, signals that an answer is needed, and writes no file

#### Scenario: A session directory outside any repository with no repository beneath it asks for a path
- **GIVEN** a session directory that is not inside a git work tree and holds no git repository
- **WHEN** workspace resolution runs for that directory
- **THEN** it reports that none was found, states that it never clones, asks for the path of an existing local repository, and writes no file

#### Scenario: A single candidate still needs the operator's confirmation
- **GIVEN** a session directory that is not inside a git work tree and holds exactly one repository
- **WHEN** workspace resolution runs for that directory
- **THEN** it lists that repository, asks the operator to confirm it, and selects nothing until the operator answers

#### Scenario: A session directory inside a repository resolves without a question
- **GIVEN** a session directory that is a repository root, and another that is a subdirectory of a repository
- **WHEN** workspace resolution runs for each
- **THEN** each resolves to that repository's root, asks no question, and reports the selection as successful

#### Scenario: A workspace under an enclosing repository still lists the repositories it holds
- **GIVEN** a session directory that is a subdirectory of a repository and holds two other repositories
- **WHEN** workspace resolution runs
- **THEN** it lists the enclosing repository first and the two repositories after it, asks the operator once, and selects nothing until the operator answers

#### Scenario: A folder of linked work trees lists each work tree
- **GIVEN** a workspace root that is not inside a git work tree and holds two linked work trees, each marked by a `.git` file rather than a `.git` directory
- **WHEN** workspace resolution runs for that root
- **THEN** both are listed as candidates

#### Scenario: A linked work tree whose git directory is gone is not a repository
- **GIVEN** a linked work tree whose `.git` file names a git directory that no longer exists, inside a workspace root and as a session directory
- **WHEN** workspace resolution runs for the workspace root and for the work tree
- **THEN** the root's list omits it, and the work tree as a session directory stops closed with a reason that names the missing git directory

#### Scenario: Dependency and hidden folders and nested repositories are not candidates
- **GIVEN** a workspace root holding a repository, a repository inside a dependency folder, a repository inside a hidden folder, a repository nested inside the first repository, a repository that is only a symbolic link, and a repository three levels down
- **WHEN** workspace resolution runs for that root
- **THEN** only the first repository is listed

#### Scenario: A very large workspace is capped and says so
- **GIVEN** a workspace root holding more repositories than the listing limit
- **WHEN** workspace resolution runs for that root
- **THEN** it lists the first repositories up to the limit in stable order and reports that the list was truncated

### Requirement: The operator's answer is validated against the listed repositories
Workspace resolution SHALL accept the operator's answer as a candidate number, a candidate name, or the path of an existing git work tree (a leading `~` meaning the home directory), and SHALL select that work tree's root. It SHALL accept a candidate number only together with the identifier of the list the operator was shown, and SHALL stop without selecting a repository and without asking again when the answer matches none of those or the identifier no longer matches the workspace.

#### Scenario: A number, a name, or a path selects a repository
- **GIVEN** a workspace root with two listed repositories and a third repository outside the workspace
- **WHEN** the operator answers with the number of the second repository, the name of the first, or the path of the third
- **THEN** each answer selects exactly the named repository's root and succeeds

#### Scenario: A named path overrides a session directory that is already inside a repository
- **GIVEN** a session directory inside one repository and a second repository elsewhere
- **WHEN** the operator answers with the second repository's path
- **THEN** it selects the second repository's root, and an answer given while no path is named still selects the session repository

#### Scenario: A home-relative path selects a repository
- **GIVEN** a workspace root and a repository under the home directory
- **WHEN** the operator answers with that repository's path written with a leading `~`
- **THEN** it selects that repository's root

#### Scenario: A numbered answer for a list that has since changed stops closed
- **GIVEN** a numbered list that was shown for a workspace root, and a new repository added to the workspace afterwards that sorts before the others
- **WHEN** the operator answers with a number and the identifier of the earlier list
- **THEN** resolution stops, names that the workspace changed since the list was shown, and selects no repository

#### Scenario: A number without a list identifier stops closed
- **GIVEN** a workspace root with two listed repositories
- **WHEN** the operator's number arrives without a list identifier
- **THEN** resolution stops and selects no repository

#### Scenario: An answer that names no repository stops closed
- **GIVEN** a workspace root with two listed repositories
- **WHEN** the operator answers with a number past the end of the list, an unknown name, or a path that is not inside a git work tree
- **THEN** resolution stops with a reason that names the answer, selects no repository, and asks no further question

### Requirement: The conductor resolves the repository before its repository-scoped checks
The delivery conductor SHALL run workspace resolution before any repository-scoped check, including the routing checks, for every entry except help. It SHALL ask once per session, keep the pack-clone warning, run every later command and stage with the resolved repository as working directory (stopping when a host cannot), send the reply to resolution, and then re-run the original arguments.

#### Scenario: The conductor instructions order resolution before repository checks
- **GIVEN** the conductor instructions and the entry reference
- **WHEN** they describe starting a run
- **THEN** workspace resolution comes before the work-item configuration check and before the routing checks, only help is exempt, the question is asked once, the pack's own clone warning remains, cloning is named as never done, every later command and stage dispatch is told to use the resolved repository as its working directory, a host that cannot do so stops, the reply to the question goes to resolution, and the original arguments run again afterwards
