/**
 * 보이는 화면과 화면 밖 이미지가 함께 쓰는 조명.
 * 바닥이 받는 빛의 합을 1에 맞춰, 바닥에 지정한 색이 그대로 보이게 한다. 벽과 천장은 방향에 따라 조금 어둡다.
 */
export function Lights() {
  return (
    <>
      <ambientLight intensity={Math.PI * 0.78} />
      <directionalLight position={[-3, 4, 2]} intensity={Math.PI * 0.2} />
      <directionalLight position={[2, 3, -4]} intensity={Math.PI * 0.15} />
    </>
  )
}
