"""Argument shapes of the finishing tools (pydantic, so the model sees them as a schema). Imported only when work runs."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class Evidence(BaseModel):
    criterion: int = Field(description="The criterion's index, from 0")
    evidence: str = Field(description="What you checked and what it showed")
    tool: str | None = Field(default=None, description="The tool of a call you made that proves it (terminal, file_editor, or any other tool you have); its real input and output are attached")
    call: str | None = Field(default=None, description="Part of that call's input that identifies it, e.g. the command you ran, or the title you gave")
    screenshot: str | None = Field(default=None, description="A PNG or JPEG in the workspace that shows it")
    file: str | None = Field(default=None, description="A workspace file that is the proof")


class CriterionVerdict(BaseModel):
    criterion: int = Field(description="The criterion's index, from 0")
    met: Literal["yes", "partly", "no", "blocked"] = Field(description="blocked: they showed they can't meet it themselves, it needs someone "
                                                         "else's tool, access or word (the note names who)")
    note: str = Field(default="", description="What you checked and found")


class QualityMark(BaseModel):
    rating: Literal["good", "ok", "weak"]
    note: str = ""


class FollowUp(BaseModel):
    summary: str = Field(description="What is worth doing next, beyond the task, one line")
    outcome: list[str] = Field(default_factory=list, description="What it would deliver, if they take it up")


class Relation(BaseModel):
    rel: Literal[
        "member_of", "owns", "works_on", "assigned_to", "reports_to", "part_of", "depends_on", "implements", "deployed_to", "documented_in",
        "decided_in", "supersedes", "contradicts", "affects", "blocks", "caused_by", "resolved_by", "prefers", "about", "mentions",
    ] = Field(description="How the entry relates to the other one (entry → other)")
    to: str = Field(description='The other one as "type:Title", e.g. "service:Billing API" or "person:Lan"')


class Question(BaseModel):
    question: str = Field(description="One precise question")
    options: list[str] = Field(default_factory=list, description="2 to 4 short answers to choose from, the one you recommend first and marked so, in the question's language; none for an open question")
