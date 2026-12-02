'use strict';

const HttpError = require('./http').HttpError;

const FLOW = ['DRAFT', 'IDEA_PENDING', 'IDEA_SELECTED', 'GENRE_SET', 'PROMPT_REVIEW',
  'STYLE_PENDING', 'STYLE_READY', 'DRAFTING', 'FINAL'];

const LEGAL = {
  DRAFT: ['IDEA_PENDING'],
  IDEA_PENDING: ['IDEA_SELECTED'],
  IDEA_SELECTED: ['GENRE_SET'],
  GENRE_SET: ['PROMPT_REVIEW'],
  PROMPT_REVIEW: ['STYLE_PENDING'],
  STYLE_PENDING: ['STYLE_READY', 'DRAFTING'],
  STYLE_READY: ['DRAFTING'],
  DRAFTING: ['FINAL'],
  FINAL: ['DRAFTING'],
};

const STAGE_LABEL = {
  DRAFT: '想法', IDEA_PENDING: '灵感生成中', IDEA_SELECTED: '已选方向', GENRE_SET: '文体已定',
  PROMPT_REVIEW: '提示词待确认', STYLE_PENDING: '待定文风', STYLE_READY: '文风已定',
  DRAFTING: '写作中', FINAL: '已定稿',
};

function canMove(from, to) {
  if (from === to) return true;
  return (LEGAL[from] || []).includes(to);
}

/* 强校验：越级返回 409 */
function assertMove(project, to) {
  if (project.state === to) return false;
  if (!canMove(project.state, to)) {
    throw new HttpError(409, '状态跳转非法：' + project.state + ' → ' + to + '，请按顺序完成前面的步骤', 'illegal_transition');
  }
  return true;
}

function progress(state) {
  const i = FLOW.indexOf(state);
  return i < 0 ? 0 : Math.round(((i + 1) / FLOW.length) * 100);
}

module.exports = { FLOW, LEGAL, STAGE_LABEL, canMove, assertMove, progress };
