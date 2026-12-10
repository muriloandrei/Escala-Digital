// Validacao do horario-base escolhido para um funcionario (v1 e aba Funcionarios da v2).
const { validateStandardShift, validateApprenticeShift } = require('./shiftValidation');

function isAprendiz(funcionario) {
  return /APRENDIZ/i.test(String(funcionario?.FUNCAO_DESCR || ''));
}

function validarHorarioBaseSelecionado(payload, funcionario, { allowedProfiles = null, apprenticeProfiles = null } = {}) {
  if (isAprendiz(funcionario)) return validateApprenticeShift(payload, apprenticeProfiles);
  const workMinutes = Number(payload.jornadaMinutos) || 528;
  const intervalMinutes = payload.intervaloMinutos == null ? 70 : Number(payload.intervaloMinutos);
  if (allowedProfiles && !allowedProfiles.has(`${workMinutes}:${intervalMinutes}`)) return ['Jornada nao atribuida a esta loja.'];
  return validateStandardShift(payload, { workMinutes, intervalMinutes,
    exactInterval: Boolean(payload.jornadaMinutos), allowProfiles: false, profileKeys: allowedProfiles });
}

module.exports = { validarHorarioBaseSelecionado, isAprendiz };
