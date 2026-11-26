'use strict';

(function() {
  'use strict';
  // Collect all top-level boards; skip any nested inside another .board
  const allBoards = document.querySelectorAll('section.board, aside.board, details.board');
  const boards = [];
  allBoards.forEach((board) => {
    if (board.parentElement && board.parentElement.classList.contains('board')) return;
    boards.push(board);
  });

  const bc = 'board-expand-btn';
  boards.forEach((board) => {
    if (board.querySelector(`.${bc}`)) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = bc;
    btn.title = 'Expand panel';
    btn.setAttribute('aria-label', 'Expand panel');
    btn.textContent = '⤢';

    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      e.preventDefault();
      const expanded = board.classList.toggle('expanded');
      btn.textContent = expanded ? '✕' : '⤢';
      btn.title = expanded ? 'Restore panel' : 'Expand panel';
      btn.setAttribute('aria-label', btn.title);
      if (expanded && board.tagName === 'DETAILS') board.open = true;
    });

    // Place button inside <summary> for details boards, otherwise append to board
    const target = board.tagName === 'DETAILS' ? board.querySelector('summary') : board;
    if (target) target.appendChild(btn);
  });

  // Close all expanded panels on Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.board.expanded').forEach((b) => {
        b.classList.remove('expanded');
        const btn = b.tagName === 'DETAILS'
          ? b.querySelector('summary')?.querySelector(`.${bc}`)
          : b.querySelector(`.${bc}`);
        if (btn) {
          btn.textContent = '⤢';
          btn.title = 'Expand panel';
          btn.setAttribute('aria-label', 'Expand panel');
        }
      });
    }
  });
})();