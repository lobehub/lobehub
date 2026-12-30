"""LobeHub as a Harbor agent: ``harbor run --agent lobehub:Agent --model <provider>/<model>``."""

from .agent import Agent

__all__ = ["Agent"]
