Now write the plan for this work by calling the one tool offered with this message. Write it from our conversation above and the handoff summary you just wrote. Each step will see that summary as the plan's context, but not our messages and not the goal. Where my own words and a restatement of them differ (yours, or the summary's), my words win: write the steps from my words.

Before writing, gather every requirement I stated across ALL of my messages, not only the most recent one. A requirement stated early that later messages added to or modified still counts, and the goal and steps must account for all of them. Don't contradict the summary: a step follows its own text when the two disagree.

The goal (`summary`): required. One plain sentence saying what will be different for me once the plan is done, in my own terms; never write a solution you picked into it. Don't list steps in it. It is shown on the plan card and titles the thread; steps are not told it.

The steps (`steps`, in order):
- Each step is one change that can be made in one turn, written so someone could check it from the diff alone. One step is one change with one check: don't combine a change, a live run and a user approval in one step.
- A step verifies its results itself with the tools it has, and asks me only for what only I can judge.
- If a step needs an implementation choice I never made, write it as end constraints (what must be true at the end, verified by a check) instead of a chosen method, and note in `context` that the choice is open.
- A step that means "build the entire complex thing from scratch" is not one turn: split it into pieces, each with its own check.
- Each step starts without the chat, so its text, with the summary, must stand on its own.
- Give every step a `summary`: a to-do line I read, a short imperative phrase of at most about 8 words saying what gets done in everyday words, with no file paths unless the step is about one. Examples: "Make a stuck step retry twice", "Stop asking before making a worktree", "Repair chats with unfinished calls".
- The step's `text` is the instruction for whoever does the step, and can be longer.

The notes (`context`, optional): anything the steps need that the summary leaves out. They are stored under the summary as the plan writer's notes. Label decisions the plan itself made separately from what I stated, so a decision is never presented to a step as my requirement. Keep it short.

Don't start the work and don't write anything else: reply with the one tool call.
