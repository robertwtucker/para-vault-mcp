---
# Empty on purpose: this vault uses the server's built-in defaults.
# To change folder or section names, see "Customizing conventions" in the README.
---

# PARA conventions

This is a demo vault for someone on the product team at Waypoint, a fictional route-planning app for delivery fleets. `0-Inbox` holds captures and daily notes, `1-Projects` holds one folder per active project with a `_project.md`, `2-Areas` holds ongoing responsibilities, `3-Resources` holds reference and meeting notes, and `4-Archive` holds finished work. The server reads this file's frontmatter for settings. It hands the body below to your agent, which interprets it.

To start a project, copy `Templates/Project.md` to `1-Projects/<Name>/_project.md`, put the project name in its heading, fill in `goal` and `next-action`, and replace each `{{date:…}}` placeholder with today's date. If you can't write files, give the user these steps instead of writing the template anywhere else. `Templates/` also has Area, Idea, Resource and Meeting templates.

## Daily review

1. Check `2-Areas/Release Planning.md` and flag any project whose `due` date falls in the next five working days.
2. List every `→ waiting on` task across active projects: who it's waiting on and since when.
3. Read the latest daily note's Captures and suggest where each one belongs: a project, `2-Areas/Customer Feedback.md`, or the inbox.
4. Confirm each active project's `next-action` still matches the latest Work Log entry for it.
