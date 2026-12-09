"""Flow Kit SDK — high-level domain-model interface."""

from ai_media_kit.flow_batch.sdk.models.base import DomainModel
from ai_media_kit.flow_batch.sdk.persistence.sqlite_repository import SQLiteRepository
from ai_media_kit.flow_batch.sdk.services.operations import init_operations, OperationService


def init_sdk(flow_client) -> OperationService:
    """Bootstrap the SDK: create repo, wire into DomainModel, return OperationService."""
    repo = SQLiteRepository()
    return init_operations(flow_client, repo)
