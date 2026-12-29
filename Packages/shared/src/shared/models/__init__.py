# Módulo init que carga todos los modelos para simplificar importaciones y prevenir imports circulares.

from .actors import Actor, ActorSegment
from .audit import ActivityLog, LogActionType
from .auth import (
    Permission,
    RefreshSession,
    ResourceRole,
    SystemRole,
    User,
    UserDetails,
    UserProfile,
    UserTier,
)
from .files import (
    Attachment,
    DriveAccessGrant,
    DriveConfig,
    DriveFolder,
    DriveUploadSession,
    File,
    FileType,
)
from .forms import (
    CardTemplate,
    Field,
    FieldChoice,
    FieldChoiceTextInput,
    FieldGroup,
    Form,
    Question,
    QuestionLoopReference,
    Section,
    SectionType,
)
from .grading import Criterion, FormResult, Grade, QuestionResult, Result, SectionResult
from .interactions import Comment, CommentType, Notification, NotificationType
from .links import (
    MultiChoiceOptionLink,
    AssignmentIndicatorResponsibility,
    ResourceRolePermissionLink,
    SystemRolePermissionLink,
    UserActorLink,
    SubmissionReopenRequest,
    UserFormAssignment,
    UserSystemRoleLink,
)
from .reference import FieldType, RelationalOperator, RuleType, SubmissionStatusType
from .rules import FieldDependency, FieldRule, SectionDependency
from .submissions import (
    Answer,
    AnswerBoolean,
    AnswerCardEntry,
    AnswerChoiceText,
    AnswerDate,
    AnswerFile,
    AnswerMultiChoice,
    AnswerNumeric,
    AnswerSingleChoice,
    AnswerText,
    Submission,
)

__all__ = [
    # Auth & Security
    "Permission",
    "ResourceRole",
    "SystemRole",
    "UserTier",
    "User",
    "RefreshSession",
    "UserDetails",
    "UserProfile",
    # Audit & Files
    "LogActionType",
    "ActivityLog",
    "Attachment",
    "DriveFolder",
    "DriveUploadSession",
    "DriveAccessGrant",
    "DriveConfig",
    "FileType",
    "File",
    # Interactions
    "CommentType",
    "NotificationType",
    "Comment",
    "Notification",
    # Actors
    "Actor",
    "ActorSegment",
    # Forms
    "CardTemplate",
    "FieldChoice",
    "FieldChoiceTextInput",
    "FieldGroup",
    "Field",
    "Form",
    "Question",
    "QuestionLoopReference",
    "Section",
    "SectionType",
    # Grading
    "Criterion",
    "Grade",
    "Result",
    "FormResult",
    "QuestionResult",
    "SectionResult",
    # Links
    "SystemRolePermissionLink",
    "ResourceRolePermissionLink",
    "UserSystemRoleLink",
    "UserActorLink",
    "UserFormAssignment",
    "AssignmentIndicatorResponsibility",
    "SubmissionReopenRequest",
    "MultiChoiceOptionLink",
    # Reference
    "FieldType",
    "RelationalOperator",
    "RuleType",
    "SubmissionStatusType",
    # Rules
    "FieldDependency",
    "FieldRule",
    "SectionDependency",
    # Submissions
    "Answer",
    "AnswerBoolean",
    "AnswerCardEntry",
    "AnswerChoiceText",
    "AnswerDate",
    "AnswerFile",
    "AnswerMultiChoice",
    "AnswerNumeric",
    "AnswerSingleChoice",
    "AnswerText",
    "Submission",
]
