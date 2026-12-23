"""Offline version of the issue-template priority rules."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Template:
    seq: int
    group: str
    difficulty: str
    text: str
    active: bool = True


def choose(templates, group, level):
    rows = [t for t in templates if t.active]
    for audience, difficulty in [(group or "직장인", level or "적당히쉽게"),
                                 (group or "직장인", None), ("직장인", None)]:
        found = [t for t in rows if t.group == audience and
                 (difficulty is None or t.difficulty == difficulty)]
        if found:
            return max(found, key=lambda t: t.seq).text
    return None


if __name__ == "__main__":
    examples = [Template(1, "직장인", "핵심만", "출근 전 대체 경로를 확인하세요."),
                Template(2, "학생", "아주쉽게", "첫 수업 전에 바뀐 버스 정류장을 확인하세요."),
                Template(3, "학생", "핵심만", "통학 버스 정류장 변경"),
                Template(4, "학생", "핵심만", "폐기한 문구", False)]
    assert choose(examples, "학생", "핵심만") == examples[2].text
    assert choose(examples, "학생", "적당히쉽게") == examples[2].text
    assert choose(examples, "은퇴자", "핵심만") == examples[0].text
    assert choose([], "학생", "핵심만") is None
    print(choose(examples, "학생", "아주쉽게"))
