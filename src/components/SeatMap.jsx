import React from 'react';

const ROW_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function getRowLabel(rowIdx) {
  if (rowIdx < ROW_LETTERS.length) return ROW_LETTERS[rowIdx];
  return `R${rowIdx + 1}`;
}

function getGridColumns(capacity) {
  if (capacity <= 4) return capacity;
  if (capacity <= 9) return 3;
  if (capacity <= 16) return 4;
  if (capacity <= 30) return 6;
  return 8;
}

export function formatSeatLabel(seatNo, capacity, seatCols = null) {
  if (!seatNo || seatNo < 1) return null;
  const cols = seatCols || getGridColumns(Math.max(1, Number(capacity) || 1));
  const zeroIdx = seatNo - 1;
  const r = Math.floor(zeroIdx / cols);
  const c = zeroIdx % cols;
  return `${getRowLabel(r)}${c + 1}`;
}

export function SeatMap({
  capacity = 0,
  seatCols = null,
  confirmedCount = 0,
  invitedCount = 0,
  occupiedSeats = null,
  guestSeats = null,
  myStatus = null,
  mySeatNo = null,
  selectedSeatIndex = null,
  onSelectSeat = null,
  holders = null,
  invitedHolders = null,
  interactiveAvailable = false,
  interactiveGuestEdit = false,
  compact = false,
}) {
  const safeCapacity = Math.max(0, Number(capacity) || 0);
  const cols = seatCols || getGridColumns(safeCapacity);
  const totalRows = Math.ceil(safeCapacity / cols);
  const hasAisle = cols >= 6;
  const aisleAfterCol = Math.floor(cols / 2) - 1;

  const seats = Array.from({ length: safeCapacity }, (_, i) => ({
    index: i,
    seatNo: i + 1,
    kind: 'EMPTY',
    holder: null,
    guest: null,
  }));

  if (Array.isArray(guestSeats) && guestSeats.length > 0) {
    for (const gs of guestSeats) {
      const sn = typeof gs === 'number' ? gs : gs.seat_no;
      if (sn >= 1 && sn <= safeCapacity) {
        seats[sn - 1].kind = 'GUEST';
        seats[sn - 1].guest = typeof gs === 'number' ? { seat_no: sn } : gs;
      }
    }
  }

  const hasDetailedHolders = Array.isArray(holders) || Array.isArray(invitedHolders);

  if (hasDetailedHolders) {
    const allDetailed = [
      ...(holders || []).map((h) => ({
        holder: h,
        kind:
          h.status === 'ATTENDED'
            ? 'ATTENDED'
            : h.status === 'NO_SHOW'
            ? 'NO_SHOW'
            : 'CONFIRMED',
      })),
      ...(invitedHolders || []).map((h) => ({
        holder: h,
        kind: 'INVITED',
      })),
    ];

    const unplaced = [];
    for (const item of allDetailed) {
      const sn = item.holder.seat_no;
      if (sn && sn >= 1 && sn <= safeCapacity && seats[sn - 1].kind === 'EMPTY') {
        seats[sn - 1].kind = item.kind;
        seats[sn - 1].holder = item.holder;
      } else {
        unplaced.push(item);
      }
    }

    let cursor = 0;
    for (const item of unplaced) {
      while (cursor < safeCapacity && seats[cursor].kind !== 'EMPTY') cursor += 1;
      if (cursor < safeCapacity) {
        seats[cursor].kind = item.kind;
        seats[cursor].holder = item.holder;
      }
    }
  } else if (Array.isArray(occupiedSeats) && occupiedSeats.length > 0) {
    const isMyConfirmed = ['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(myStatus);
    const isMyInvited = myStatus === 'INVITED';

    for (const occ of occupiedSeats) {
      const idx = occ.seat_no - 1;
      if (idx >= 0 && idx < safeCapacity && seats[idx].kind !== 'GUEST') {
        if (mySeatNo && occ.seat_no === mySeatNo) {
          if (isMyConfirmed) seats[idx].kind = 'MINE_CONFIRMED';
          else if (isMyInvited) seats[idx].kind = 'MINE_INVITED';
          else seats[idx].kind = occ.kind;
        } else {
          seats[idx].kind = occ.kind;
        }
      }
    }
  } else {
    const isMyConfirmed = ['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(myStatus);
    const isMyInvited = myStatus === 'INVITED';

    const emptyIndices = seats
      .filter((s) => s.kind === 'EMPTY')
      .map((s) => s.index);

    const occupiedTotal = Math.min(emptyIndices.length, Math.max(0, confirmedCount));
    const invitedTotal = Math.min(
      emptyIndices.length - occupiedTotal,
      Math.max(0, invitedCount)
    );

    const myConfirmedSlot = isMyConfirmed && occupiedTotal > 0 ? occupiedTotal - 1 : -1;
    const myInvitedSlot =
      isMyInvited && invitedTotal > 0 ? occupiedTotal + invitedTotal - 1 : -1;

    for (let k = 0; k < emptyIndices.length; k++) {
      const idx = emptyIndices[k];
      if (k < occupiedTotal) {
        seats[idx].kind = k === myConfirmedSlot ? 'MINE_CONFIRMED' : 'CONFIRMED';
      } else if (k < occupiedTotal + invitedTotal) {
        seats[idx].kind = k === myInvitedSlot ? 'MINE_INVITED' : 'INVITED';
      }
    }
  }

  const rows = [];
  for (let r = 0; r < totalRows; r++) {
    const rowSeats = [];
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (idx < safeCapacity) {
        rowSeats.push({
          ...seats[idx],
          label: `${getRowLabel(r)}${c + 1}`,
          col: c,
        });
      }
    }
    rows.push({ rowLabel: getRowLabel(r), items: rowSeats });
  }

  const showGuestLegend =
    (Array.isArray(guestSeats) && guestSeats.length > 0) || interactiveGuestEdit;

  return (
    <div className="w-full select-none">
      <div className="mb-5 flex flex-col items-center">
        <div className="h-2 w-4/5 max-w-xs rounded-full bg-gradient-to-r from-slate-200 via-indigo-400/70 to-slate-200 shadow-xs" />
        <span className="mt-1.5 text-[11px] font-medium tracking-wide text-slate-400">
          Khu vực diễn giả / Màn chiếu
        </span>
      </div>

      <div className="max-h-72 overflow-y-auto px-1 py-1">
        <div className="mx-auto flex w-fit flex-col gap-2">
          {rows.map((row) => (
            <div key={row.rowLabel} className="flex items-center gap-2">
              <span className="w-4 text-right text-[11px] font-semibold text-slate-400">
                {row.rowLabel}
              </span>

              <div className="flex items-center gap-1.5">
                {row.items.map((seat) => {
                  const isSelected = selectedSeatIndex === seat.index;
                  const canClick =
                    (interactiveAvailable && seat.kind === 'EMPTY') ||
                    (interactiveGuestEdit &&
                      (seat.kind === 'EMPTY' || seat.kind === 'GUEST')) ||
                    (hasDetailedHolders && seat.holder && onSelectSeat);

                  let seatStyle =
                    'border-slate-200 bg-white text-slate-500 hover:border-indigo-400 hover:text-indigo-700';
                  let backrestStyle = 'bg-slate-200';
                  let tooltip = `${seat.label} · Còn trống`;
                  let inlineBgStyle = undefined;

                  if (isSelected) {
                    seatStyle =
                      'border-indigo-600 bg-indigo-600 text-white shadow-sm shadow-indigo-600/25 ring-2 ring-indigo-600/20';
                    backrestStyle = 'bg-indigo-400';
                    tooltip = `${seat.label} · Đang chọn`;
                  } else if (seat.kind === 'GUEST') {
                    seatStyle = 'border-slate-300 text-slate-500';
                    backrestStyle = 'bg-slate-400/60';
                    inlineBgStyle = {
                      backgroundImage:
                        'repeating-linear-gradient(-45deg, #f1f5f9, #f1f5f9 4px, #e2e8f0 4px, #e2e8f0 8px)',
                    };
                    tooltip = seat.guest?.guest_name
                      ? `${seat.label} · Khách mời: ${seat.guest.guest_name}`
                      : `${seat.label} · Ghế khách mời`;
                  } else if (seat.kind === 'MINE_CONFIRMED') {
                    seatStyle =
                      'border-indigo-600 bg-indigo-600 text-white shadow-xs';
                    backrestStyle = 'bg-indigo-400';
                    tooltip = `${seat.label} · Chỗ của bạn`;
                  } else if (seat.kind === 'MINE_INVITED') {
                    seatStyle =
                      'border-amber-500 bg-amber-500 text-white shadow-xs';
                    backrestStyle = 'bg-amber-300';
                    tooltip = `${seat.label} · Ghế đang mời bạn xác nhận`;
                  } else if (seat.kind === 'ATTENDED') {
                    seatStyle = 'border-teal-200 bg-teal-50 text-teal-800';
                    backrestStyle = 'bg-teal-400';
                    tooltip = seat.holder
                      ? `${seat.label} · ${seat.holder.full_name} (Có mặt)`
                      : `${seat.label} · Đã tham dự`;
                  } else if (seat.kind === 'NO_SHOW') {
                    seatStyle = 'border-rose-200 bg-rose-50 text-rose-700';
                    backrestStyle = 'bg-rose-400';
                    tooltip = seat.holder
                      ? `${seat.label} · ${seat.holder.full_name} (Vắng mặt)`
                      : `${seat.label} · Vắng mặt`;
                  } else if (seat.kind === 'CONFIRMED') {
                    seatStyle = 'border-slate-200 bg-slate-200/80 text-slate-600';
                    backrestStyle = 'bg-slate-400/70';
                    tooltip = seat.holder
                      ? `${seat.label} · ${seat.holder.full_name} (Có chỗ)`
                      : `${seat.label} · Đã có người đặt`;
                  } else if (seat.kind === 'INVITED') {
                    seatStyle = 'border-amber-200 bg-amber-50 text-amber-800';
                    backrestStyle = 'bg-amber-400';
                    tooltip = seat.holder
                      ? `${seat.label} · ${seat.holder.full_name} (Đang được mời)`
                      : `${seat.label} · Đang giữ cho lời mời`;
                  }

                  const sizeClass = compact
                    ? 'h-7 w-7 text-[10px]'
                    : 'h-8 w-8 sm:h-9 sm:w-9 text-[11px]';

                  return (
                    <React.Fragment key={seat.index}>
                      <button
                        type="button"
                        disabled={!canClick}
                        title={tooltip}
                        aria-label={tooltip}
                        style={inlineBgStyle}
                        onClick={() => canClick && onSelectSeat?.(seat.index, seat)}
                        className={`group relative flex flex-col items-center justify-center rounded-lg border font-semibold transition ${sizeClass} ${seatStyle} ${
                          canClick ? 'cursor-pointer' : 'cursor-default'
                        }`}
                      >
                        <span
                          className={`mb-0.5 h-1 w-4 rounded-full ${backrestStyle}`}
                        />
                        <span className="leading-none">{seat.label}</span>
                      </button>
                      {hasAisle && seat.col === aisleAfterCol && (
                        <div className="w-3 sm:w-4" aria-hidden="true" />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>

              <span className="w-4 text-left text-[11px] font-semibold text-slate-400">
                {row.rowLabel}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-slate-100 pt-3.5 text-[11px] text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded border border-slate-300 bg-white" />
          Còn trống
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded bg-slate-300" />
          Đã có chỗ
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded border border-amber-300 bg-amber-100" />
          Đang giữ mời
        </span>
        {showGuestLegend && (
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-3 w-3 rounded border border-slate-300"
              style={{
                backgroundImage:
                  'repeating-linear-gradient(-45deg, #f1f5f9, #f1f5f9 2px, #cbd5e1 2px, #cbd5e1 4px)',
              }}
            />
            Khách mời
          </span>
        )}
        {hasDetailedHolders ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-teal-300 bg-teal-100" />
              Có mặt
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-rose-300 bg-rose-100" />
              Vắng
            </span>
          </>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded bg-indigo-600" />
            Chỗ của bạn
          </span>
        )}
      </div>
    </div>
  );
}
