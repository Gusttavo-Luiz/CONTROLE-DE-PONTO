// Tipos de marcação, na ordem em que acontecem durante a jornada.
const PUNCH_TYPES = ['entrada', 'saida_intervalo', 'volta_intervalo', 'saida'];
const PUNCH_LABELS = {
  entrada: 'Entrada',
  saida_intervalo: 'Saída para intervalo',
  volta_intervalo: 'Volta do intervalo',
  saida: 'Saída',
};
module.exports = { PUNCH_TYPES, PUNCH_LABELS };
