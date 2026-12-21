from datetime import timedelta
from typing import Literal

# One assignee's state on a task, read off their annotation.
AssignmentStatus = Literal["pending", "done", "skipped"]

ANNOTATION_TASK_STATUS_PENDING: AssignmentStatus = "pending"
ANNOTATION_TASK_STATUS_DONE: AssignmentStatus = "done"
ANNOTATION_TASK_STATUS_SKIPPED: AssignmentStatus = "skipped"

# What one annotator's task row says about the task. `labelled` belongs to
# classify campaigns, `drawn` and `none_found` to draw campaigns.
TaskOutcome = Literal["labelled", "skipped", "drawn", "none_found"]

# How long a soft claim stays active before considered stale
CLAIM_TTL_MINUTES = 30

# The most tasks one claim-next call may name. Keeps the pick a primary-key
# lookup however large the campaign is.
CLAIM_CANDIDATES_MAX = 50

# Task-level statuses (computed from all assignments/annotations)
TaskStatus = Literal["pending", "partial", "done", "skipped", "conflicting"]

TASK_STATUS_PENDING: TaskStatus = "pending"
TASK_STATUS_PARTIAL: TaskStatus = "partial"
TASK_STATUS_DONE: TaskStatus = "done"
TASK_STATUS_SKIPPED: TaskStatus = "skipped"
TASK_STATUS_CONFLICTING: TaskStatus = "conflicting"

# Embeddings related
EMBD_MIN_N_NEIGHBOURS = 5

# --- The changes poll: how one annotator picks up another's work -------------

# How many changed annotations one poll carries. Past this the client is told to
# refetch its tiles: catching up shape by shape would cost more than the render
# it saves.
CHANGES_LIMIT = 500

# Rows are stamped when their transaction runs, not when it commits, so a poll
# taken between the two would never see them again. Every poll re-reads this far
# back; ids are what the client merges on, so seeing one twice is free. Wider
# than it strictly needs to be, because the cost of re-reading a few rows is a
# millisecond and the cost of missing one is that it is missed for good.
CHANGES_OVERLAP = timedelta(seconds=5)

# How far back a deletion stays readable. Clients poll every few seconds, so
# this only has to cover a page left open over a long weekend; a cursor older
# than it is answered with "refetch your tiles" instead.
DELETION_RETENTION = timedelta(days=7)
