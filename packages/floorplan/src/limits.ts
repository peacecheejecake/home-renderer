/**
 * 작업용 이미지와 결과 이미지의 긴 변 한도(픽셀).
 *
 * iOS Safari는 캔버스 하나의 넓이가 16,777,216픽셀(4096 x 4096)을 넘으면 오류 없이 빈 화면을 그린다.
 * 긴 변을 4096으로 묶으면 가로세로 비율과 관계없이 이 넓이를 넘지 않는다. 픽셀당 4바이트라 캔버스 하나는
 * 최대 64MB이고, 보정할 때 원본과 결과를 함께 들고 있어도 휴대폰의 캔버스 메모리 한도 안에 든다.
 * A3 도면도 약 250dpi로 남아 치수 글자를 읽을 수 있고, 12MP 사진(4032 x 3024)은 줄이지 않는다.
 */
export const MAX_SIDE = 4096

/**
 * 읽을 수 있는 원본의 픽셀 수 한도. 줄이려면 먼저 전체를 풀어야 하는데, 이때 픽셀당 4바이트가 든다.
 * 108MP 휴대폰 사진까지 받고, 그보다 크면 모바일 브라우저가 탭을 종료할 수 있어 풀기 전에 거절한다.
 */
export const MAX_INPUT_PIXELS = 120_000_000

/** 읽을 수 있는 파일 크기 한도. 형식과 손상 여부를 확인하려고 파일 전체를 메모리에 올린다. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024

/** 호출하는 쪽이 준 한도를 1 이상 MAX_SIDE 이하의 정수로 맞춘다. */
export const clampMaxSide = (value = MAX_SIDE): number =>
  Number.isFinite(value) ? Math.min(MAX_SIDE, Math.max(1, Math.floor(value))) : MAX_SIDE

/** 비율을 지키며 긴 변을 한도 안으로 줄인 크기. 키우지 않는다. */
export function fitWithin(width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}
