from shared.utils import BaseDomainError


class ActorError(BaseDomainError):
    """Base error for Actor domain logic."""

    status_code = 400
    message = "An error occurred in the Actor service."


class ActorSegmentError(BaseDomainError):
    """Base error for Actor domain logic."""

    status_code = 400
    message = "An error occurred in the Actor Segment service."


class ActorAlreadyExistsError(ActorError):
    status_code = 409  # Conflict is more accurate for "already exists"
    message = "This actor is already registered in the system."


class ActorSegmentAlreadyExistsError(ActorSegmentError):
    status_code = 409  # Conflict is more accurate for "already exists"
    message = "This actor is already registered in the system."


class ActorNotFoundError(ActorError):
    status_code = 404  # Not Found
    message = "The specified actor could not be found."


class ActorSegmentNotFoundError(ActorSegmentError):
    status_code = 404  # Not Found
    message = "The specified segment could not be found."


class FormError(BaseDomainError):
    """Base error for Form design domain logic."""

    status_code = 400
    message = "An error occurred in the Form design service."


class FormAlreadyExistsError(FormError):
    status_code = 409  # Conflict
    message = "A form with this code is already registered in the system."


class FormNotFoundError(FormError):
    status_code = 404  # Not Found
    message = "The specified form could not be found."


class FieldTypeNotFoundError(FormError):
    status_code = 404  # Not Found
    message = "The specified field type could not be found."


class SectionTypeNotFoundError(FormError):
    status_code = 404  # Not Found
    message = "The specified section type could not be found."


class FormHasSubmissionsError(FormError):
    status_code = 409
    message = "The form already has submissions and can no longer be modified."


class InvalidFileFieldError(FormError):
    status_code = 422
    message = "File fields need valid allowed file types and a maximum size within their limits."


class InvalidNumericFieldError(FormError):
    status_code = 422
    message = "Numeric fields need a unit, and their maximum cannot be lower than their minimum."


class InvalidFieldTypeReferenceError(FormError):
    status_code = 422
    message = "Each field needs `field_type_id` or `field_type_code`."


class QuestionDependencyError(FormError):
    status_code = 422
    message = "The question dependency refers to a question that does not exist or is not a Yes/No question."


class QuestionSourceError(FormError):
    status_code = 422
    message = "The source question of a linked loop question is invalid."


class FormEditionClosedError(FormError):
    status_code = 409
    message = "The edition of this form is closed, so its structure can no longer be modified."


class FormEditionOpenError(FormError):
    status_code = 409
    message = "Close the edition of the form before downloading templates or loading historical data."


class FormEditionHasDataError(FormError):
    status_code = 409
    message = "The form already has responses or results loaded, so its edition cannot be reopened."


class HistoricalForbiddenError(FormError):
    status_code = 403
    message = "Only administrators can manage historical data."


class HistoricalFileError(FormError):
    status_code = 422
    message = "The uploaded file is not a valid template of this form."


class RelationalOperatorNotFoundError(FormError):
    status_code = 500
    message = "The 'eq' relational operator is not seeded."


class FormStructureConflictError(FormError):
    status_code = 409  # Conflict
    message = "Duplicate codes were found within the submitted form structure."

class FormHierarchyError(FormError):
    status_code = 422
    message = "The form must be organized as Component > Variable > Indicator > Question."


class FormForbiddenError(FormError):
    status_code = 403
    message = "Only an administrator can delete forms."


class AssignmentForbiddenError(FormError):
    status_code = 403
    message = "Only an administrator can assign forms."


class AssignmentNotFoundError(FormError):
    status_code = 404
    message = "The assignment could not be found."


class AssignmentNotOwnedError(FormError):
    status_code = 403
    message = "The assignment belongs to another user."


class InvalidComponentSelectionError(FormError):
    status_code = 422
    message = "One or more selected components do not belong to the assigned form."


class AssignmentTargetNotFoundError(FormError):
    status_code = 404
    message = "The user or the form to assign could not be found."


class AssignmentResponsibilityForbiddenError(FormError):
    status_code = 403
    message = "Solo el responsable Owner de la entidad puede coordinar indicadores."


class AssignmentResponsibilityInvalidError(FormError):
    status_code = 422
    message = "Cada responsable debe ser Editor de la misma entidad y cada indicador debe pertenecer al formulario seleccionado."


class SubmissionError(BaseDomainError):
    """Base error for submission (form answers) domain logic."""

    status_code = 400
    message = "An error occurred in the Submission service."


class SubmissionFormNotFoundError(SubmissionError):
    status_code = 404
    message = "The form being answered could not be found."


class SubmissionActorMissingError(SubmissionError):
    status_code = 403
    message = "The authenticated user is not linked to any entity, so it cannot submit answers."


class SubmissionAlreadySubmittedError(SubmissionError):
    status_code = 409
    message = "This entity already submitted this form; it can no longer be modified."


class SubmissionConflictError(SubmissionError):
    status_code = 409
    message = "El borrador cambió desde que se cargó. Recargue la versión actual antes de guardar sus cambios."


class SubmissionScopeError(SubmissionError):
    status_code = 403
    message = "Esta cuenta solo puede diligenciar indicadores asignados; el Owner de la entidad es quien puede radicar el formulario."


class SubmissionInvalidError(SubmissionError):
    status_code = 422
    message = "The submitted answers do not match the form."


class SubmissionNotFoundError(SubmissionError):
    status_code = 404
    message = "The submission could not be found."


class SubmissionForbiddenError(SubmissionError):
    status_code = 403
    message = "Only an administrator can delete submissions."


class SubmissionHasGradesError(SubmissionError):
    status_code = 409
    message = "This submission already has grades; confirm to delete it together with them."


class ReopenForbiddenError(SubmissionError):
    status_code = 403
    message = "Only an administrator can resolve reopen requests."


class ReopenRequestNotFoundError(SubmissionError):
    status_code = 404
    message = "The reopen request could not be found."


class ReopenNotAllowedError(SubmissionError):
    status_code = 409
    message = "Only a form that was already submitted can be reopened."


class ReopenAlreadyPendingError(SubmissionError):
    status_code = 409
    message = "There is already a pending reopen request for this form."


class ReopenAlreadyResolvedError(SubmissionError):
    status_code = 409
    message = "This reopen request was already resolved."


class FileUploadError(FormError):
    status_code = 422
    message = "The uploaded file is not valid for this field."


class FileNotFoundError_(FormError):
    status_code = 404
    message = "The requested file does not exist."


class FileAccessError(FormError):
    status_code = 404  # no revelar la existencia del archivo
    message = "The requested file does not exist."


class DriveIntegrationError(FormError):
    status_code = 502
    message = "No fue posible comunicarse con Google Drive. Intenta de nuevo."


class DriveNotFoundError(DriveIntegrationError):
    status_code = 404
    message = "El recurso solicitado no existe en Google Drive."


class DriveQuotaError(FormError):
    status_code = 503
    message = "Google Drive alcanzó temporalmente su límite de almacenamiento o compartición. Intenta de nuevo en unos minutos."


class UploadSessionExpiredError(FormError):
    status_code = 410
    message = "La sesión de carga expiró o ya fue procesada; inicia la subida nuevamente."


class FileAuthSessionError(FormError):
    status_code = 401
    message = "Tu sesión no está activa; vuelve a iniciar sesión."
