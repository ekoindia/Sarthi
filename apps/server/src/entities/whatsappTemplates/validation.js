'use strict';

// Field-level validation for the WhatsApp Template resource — just
// name/template_id/variables (an ordered list of plain labels, no code).

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function fieldError(field, reason) {
  return { field, reason };
}

function validateVariables(variables, fieldErrors) {
  if (!Array.isArray(variables)) {
    fieldErrors.push(fieldError('variables', 'must be an array'));
    return null;
  }
  const out = [];
  variables.forEach((v, i) => {
    const label = typeof v === 'string' ? v.trim() : '';
    if (isBlank(label)) {
      fieldErrors.push(fieldError(`variables[${i}]`, 'must be a non-empty string'));
      return;
    }
    out.push(label);
  });
  return fieldErrors.length ? null : out;
}

function validateCreate(body) {
  const fieldErrors = [];
  const value = {};

  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (isBlank(name)) {
    fieldErrors.push(fieldError('name', 'is required'));
  } else if (name.length > 100) {
    fieldErrors.push(fieldError('name', 'must be at most 100 characters'));
  } else {
    value.name = name;
  }

  const templateId = typeof body.template_id === 'string' ? body.template_id.trim() : String(body.template_id ?? '').trim();
  if (isBlank(templateId) || !/^\d+$/.test(templateId)) {
    fieldErrors.push(fieldError('template_id', 'must be the numeric template ID from your WhatsApp provider'));
  } else {
    value.template_id = templateId;
  }

  const variables = validateVariables(body.variables ?? [], fieldErrors);
  if (variables) value.variables = variables;

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

function validatePatch(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }
  const fieldErrors = [];
  const value = {};

  if ('name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (isBlank(name) || name.length > 100) {
      fieldErrors.push(fieldError('name', 'must be 1-100 characters'));
    } else {
      value.name = name;
    }
  }

  if ('template_id' in body) {
    const templateId = typeof body.template_id === 'string' ? body.template_id.trim() : String(body.template_id ?? '').trim();
    if (isBlank(templateId) || !/^\d+$/.test(templateId)) {
      fieldErrors.push(fieldError('template_id', 'must be the numeric template ID from your WhatsApp provider'));
    } else {
      value.template_id = templateId;
    }
  }

  if ('variables' in body) {
    const variables = validateVariables(body.variables, fieldErrors);
    if (variables) value.variables = variables;
  }

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

module.exports = { validateCreate, validatePatch };
