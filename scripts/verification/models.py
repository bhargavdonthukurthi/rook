"""Data models for developer verification framework."""
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Dict, List, Optional, Set


class Status(str, Enum):
    PASSED = "passed"
    FAILED = "failed"
    BLOCKED = "blocked"
    SKIPPED = "skipped"
    INTERRUPTED = "interrupted"


@dataclass
class Check:
    id: str
    name: str
    command: List[str]
    working_dir: str = "."
    dependencies: List[str] = field(default_factory=list)
    timeout_seconds: int = 600
    profiles: Set[str] = field(default_factory=set)
    env: Dict[str, str] = field(default_factory=dict)
    parser: str = "generic"
    exclusive_group: Optional[str] = None
    description: str = ""


@dataclass
class CheckResult:
    check_id: str
    name: str
    command: List[str]
    working_dir: str
    status: Status
    exit_code: Optional[int]
    start_time: str
    end_time: str
    duration_seconds: float
    test_counts: Dict[str, int] = field(default_factory=lambda: {"passed": 0, "failed": 0, "skipped": 0})
    log_path: str = ""
    failure_summary: List[str] = field(default_factory=list)
    reproduction_command: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "check_id": self.check_id,
            "name": self.name,
            "command": self.command,
            "working_dir": self.working_dir,
            "status": self.status.value,
            "exit_code": self.exit_code,
            "start_time": self.start_time,
            "end_time": self.end_time,
            "duration_seconds": round(self.duration_seconds, 2),
            "test_counts": self.test_counts,
            "log_path": self.log_path,
            "failure_summary": self.failure_summary,
            "reproduction_command": self.reproduction_command,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "CheckResult":
        return cls(
            check_id=data["check_id"],
            name=data["name"],
            command=data["command"],
            working_dir=data["working_dir"],
            status=Status(data["status"]),
            exit_code=data.get("exit_code"),
            start_time=data["start_time"],
            end_time=data["end_time"],
            duration_seconds=data["duration_seconds"],
            test_counts=data.get("test_counts", {"passed": 0, "failed": 0, "skipped": 0}),
            log_path=data.get("log_path", ""),
            failure_summary=data.get("failure_summary", []),
            reproduction_command=data.get("reproduction_command", ""),
        )


@dataclass
class RunSummary:
    run_id: str
    profile: str
    start_time: str
    end_time: str
    duration_seconds: float
    git_info: Dict[str, Any]
    overall_status: Status
    is_partial: bool = False
    results: List[CheckResult] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "run_id": self.run_id,
            "profile": self.profile,
            "start_time": self.start_time,
            "end_time": self.end_time,
            "duration_seconds": round(self.duration_seconds, 2),
            "git_info": self.git_info,
            "overall_status": self.overall_status.value,
            "is_partial": self.is_partial,
            "checks": [r.to_dict() for r in self.results],
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "RunSummary":
        return cls(
            run_id=data["run_id"],
            profile=data.get("profile", "custom"),
            start_time=data["start_time"],
            end_time=data["end_time"],
            duration_seconds=data["duration_seconds"],
            git_info=data.get("git_info", {}),
            overall_status=Status(data["overall_status"]),
            is_partial=data.get("is_partial", False),
            results=[CheckResult.from_dict(c) for c in data.get("checks", [])],
        )
