# Skills

A skill is a folder of instructions the model can use. You write it; the app
only reads it. This page says what a skill is made of and how to write a good
one. How the app loads skills internally is in `docs/guide.md`, "Skills".

## Anatomy

A skill is a folder with a file named `SKILL.md` in it:

```
~/.wicho/skills/
  pdf-forms/
    SKILL.md
    field-names.md      (optional: other files the instructions point at)
```

`SKILL.md` has two parts, a header and the instructions:

```
---
name: pdf-forms
description: Use when asked to fill in or check a PDF form.
---
1. Read field-names.md in this folder.
2. ...
```

- **Header.** A block between two lines of `---` at the very top of the file,
  one `key: value` per line. `name` and `description` are required. A value
  must fit on one line. Other keys are ignored.
- **Instructions.** Everything after the header. It is plain text for the model
  to follow.
- **Other files.** The skill's folder can hold more files. When the model opens
  the skill it is given the folder's path, and your instructions can tell it to
  read those files with its file-reading tool.
- **Scripts.** The folder can also hold scripts. Your instructions can tell the
  model to run one, for example "run `check.sh` in this folder". It runs
  through the Terminal tool, so Terminal has to be on, and you approve the
  command like any other. A skill has no way to run a script on its own.

Where skills are read from, in this order:

1. Yours: `~/.wicho/skills`.
2. The chat's project: a `.wicho/skills` folder inside the chat's working
   folder. It is the same shape as yours, so it can live in the project's
   repository. A chat with no working folder has no project skills.

If two skills have the same name (capitals don't matter), yours is used and the
other is skipped.

What the app does with a skill:

- The prompt lists each skill's **name and description only**.
- The model opens a skill with the `load_skill` tool, which needs no approval,
  and gets the instructions and the folder path back.
- A skill can't run anything by itself. It tells the model what to do, and any
  command, including one that runs a script from the skill, still goes through
  the usual approval.

What is skipped: a folder with no `SKILL.md` is not a skill, and a folder whose
name starts with a dot is ignored. A `SKILL.md` with no header, no name or no
description, or a name already taken, is skipped, and Settings → Skills says
why. That page covers your own skills only. A project's skills are not shown
there, and a broken one is reported nowhere, so to check a project skill start
a chat in that project and see whether the model offers it.

## Best practices

- **Write the description as "use when".** The description is all the model
  sees until it opens the skill, so it has to say when the skill applies, not
  what is inside. "Use when asked to restart the app" works; "Server
  utilities" doesn't. Keep it to a sentence or two.
- **One skill, one job.** Several narrow skills are easier for the model to
  choose from than one that covers everything.
- **Choose a short, unique name.** Lowercase words joined by dashes, like
  `commit-message`. A name that matches one of yours hides a project's skill of
  that name.
- **Put steps in order and say when to stop.** Write to the model: what to
  check first, the exact commands, what a good result looks like, and when to
  stop and ask the user. If a step runs a script from the skill's folder, give
  the exact command and say what a good result looks like.
- **Keep `SKILL.md` short.** Once opened, its text is part of the conversation
  and counts against the model's context (the context breakdown lists it as
  Skills). Move long reference material into other files in the folder, and say
  in the instructions which file to read and when.
- **Keep what is about one project in that project.** Put it in the project's
  `.wicho/skills`, so it travels with the code. Keep your own habits in
  `~/.wicho/skills`.
- **Don't put secrets in a skill.** A project's skills sit in its repository
  with the code, and the text of any skill the model opens is sent to the model.
- **Try it.** Ask for a task that should match, and check that the model opens
  the skill. If it doesn't, check the description first, since that is all the
  model sees when it chooses.
