# Command workflow

Commands are documented `../api/command`. 

## Required spec format

Use these headings in order. Write `Open` beside a question that needs a decision. Use `N/A` with a reason when a section does not apply, or `TK` when the section needs to be completed.

- Scope: is it a solid, sheet metal operation, sketch constraint or something else?
- Intent: general description, used in user guide and SDK
- Inputs: valid input geometry and validation rules
- Parameters: parameter schema, including validation rules and conditional processing
- Preview, results and effects: what is returned after this operation, what are the effects and results
- Topology and references: resulting topology description 
- Errors: error code definition
- Test cases: cases that need to pass
- History: implementation history

## Rules

- feature specs must be consistent and match the format
- Write Scope through Errors as rules for every valid use of the command or named mode. Put scenario-specific geometry, dimensions, selections, call sequences, and expected results in Test cases. Units, defaults, tolerances, and limits that define the contract belong with the relevant input or parameter.
- State each contract rule once. When a section already covers a rule, edit that passage. Record current implementation coverage in History.
- no test should be generated if it is not documented in the test cases, and no test case should be accepted if it contradicts the scope or intent, or uses undocumented inputs and parameters
- new features should not break the consistency of the code, SDK, protocol, UI, or implementation 
- Build regression geometry through public API commands in shared test setup. Generate save files at runtime for persistence and upload checks; do not check in `.pamatcad` fixtures.
- Performance scenarios belong in the separate, opt-in `tests/performance/` suite. Run them only for performance investigations or optimization, not as routine feature validation or a requirement before completing a feature. See [Performance testing](performance.md).

## Command ownership

Each modeling tool has a public command and timeline operation for its own intent. Reuse shared geometry, validation, and preview code below the command boundary. Handle legacy command encodings when reading old timelines.

## Solid operation output

**Every solid operation must produce repaired, validated, face-optimized solids.** Apply the command's intended Boolean merges and remove redundant internal boundaries. Merge adjacent faces on the same surface and contiguous edges on the same curve where topology permits, within modeling tolerances. Preserve intended geometry, separate bodies, real creases, required seams, and surviving references.

Preview, Apply, and replay share this requirement. If repair cannot produce valid geometry, report a feature error and publish no output from that operation.

## Workflow and artifacts

- spec.md: specification
- operation.json: agent-generated spec file

TK: documentation
TK: protocol generation
