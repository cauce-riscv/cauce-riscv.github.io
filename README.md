# Segmentación de instrucciones en RISC-V

Simulador del cauce de 5 etapas de RISC-V para aprender cómo funciona la segmentación de instrucciones, qué riesgos aparecen y cómo se resuelven.

Enlace: https://cauce-riscv.github.io/

## El cauce

| Etapa | Qué hace |
|---|---|
| IF | Captar la instrucción de memoria y calcular PC + 4 |
| ID | Decodificar la instrucción y leer los registros |
| EX | Operar en la ALU o calcular una dirección |
| MEM | Leer (`lw`) o escribir (`sw`) un dato en memoria |
| WB | Escribir el resultado en el registro destino |

## Qué se puede hacer

- Avanzar ciclo a ciclo (con las flechas del teclado) o reproducir (barra espaciadora), en tres velocidades.
- Ver el **código coloreado por etapa**: cada línea se pinta con el color de la etapa en la que está su instrucción.
- Poner **puntos de parada** tocando el círculo de una línea: «Reproducir» se detiene cuando esa instrucción entra en IF.
- Ver en cada etapa **qué hace la instrucción y con qué valores** (por ejemplo `5 + 3 = 8`, `lee mem[0] → 10`, `x1 ← 8`).
- Ver el diagrama del cauce con la misma notación de los prácticos: `(ID)` para una burbuja, `--` para una instrucción que todavía no pudo ser captada y `✗` para una instrucción anulada.
- Leer en cada ciclo qué riesgo aparece y por qué.
- Cambiar cuatro opciones y comparar:
  - **Memoria:** Von Neumann (una sola) o Harvard (instrucciones y datos por separado).
  - **Adelantamiento:** sí o no.
  - **El salto se resuelve en:** EX o ID.
  - **Predicción de saltos:** siempre «no se toma», o un **BTB de 1 bit** que recuerda qué hizo cada salto la última vez. Con el BTB se ve su tabla, ciclo a ciclo.
- Escribir tu propio programa y compartirlo con el botón **🔗 Compartir**: copia un enlace con el programa y las opciones (`?prog=...&mem=H&fwd=1&br=EX&pred=NT`).
- **🎯 Modo práctica:** antes de cada ciclo, el simulador pregunta qué va a pasar (nada, riesgo estructural, riesgo de datos, adelantamiento o salto tomado) y cuenta los aciertos.
- **Comparar las soluciones:** una tabla corre el mismo programa con las 8 combinaciones de opciones y muestra ciclos, CPI, burbujas e instrucciones anuladas; la mejor queda en verde y «Usar» la abre ciclo a ciclo.
- Ver en el dibujo del cauce los registros de segmentación (IF/ID, ID/EX, EX/MEM, MEM/WB), la flecha de **adelantamiento** y, en el ciclo en que se detecta un riesgo de datos, una flecha punteada naranja que explica por qué el dato no llega a tiempo a ID. Si el salto se resuelve en ID, una flecha verde muestra el dato que llega desde EX/MEM al comparador del salto.
- Tocar un ciclo del diagrama para ir directo a él. Al pasar el mouse por una burbuja, dice qué dato espera.
- Elegir tema claro u oscuro (el claro se ve mejor en el proyector).

## Ejemplos

Cada ejemplo se puede abrir directo con `?ejemplo=`, por ejemplo https://cauce-riscv.github.io/?ejemplo=cargauso:

| Enlace | Qué muestra |
|---|---|
| `?ejemplo=estructural` | Riesgo estructural: `lw` en MEM y la captación en IF chocan en la memoria única |
| `?ejemplo=harvard` | Solución: memoria Harvard |
| `?ejemplo=datos` | Riesgo de datos sin adelantamiento: 2 burbujas |
| `?ejemplo=adelantamiento` | Solución: adelantamiento, sin burbujas |
| `?ejemplo=cargauso` | Riesgo de carga-uso: con adelantamiento igual hace falta 1 burbuja |
| `?ejemplo=reordenar` | Solución: reordenar el código |
| `?ejemplo=control` | Riesgo de control: el salto se resuelve en EX y se anulan 2 instrucciones |
| `?ejemplo=saltoid` | Solución: resolver el salto en ID, se anula 1 |
| `?ejemplo=desafio` | Carga-uso y adelantamientos en el mismo programa |
| `?ejemplo=bucle` | Un bucle: cada vuelta paga el salto. Con el salto en ID tarda más (19 ciclos contra 18): `bne` necesita x1 en ID y `addi x1` recién lo calcula, así que hay 1 burbuja por vuelta |
| `?ejemplo=bucleord` | Solución: el mismo bucle reordenado, con `addi x1` al principio. Con el salto en ID tarda 16 ciclos, sin burbujas |
| `?ejemplo=prediccion` | Solución: un BTB de 1 bit en un bucle de 5 vueltas; solo falla en la primera y en la última |

## Programas

Instrucciones: `add sub and or xor slt addi lw sw beq bne nop`, con registros `x0` a `x31`.

```
.init x4=7, x5=7, mem[0]=10   # valores iniciales (los demás empiezan en 0)
      lw   x1, 0(x2)
      beq  x4, x5, fin
      addi x6, x6, 1
fin:  or   x11, x12, x13
```

## Supuestos

- Cada etapa dura 1 ciclo de reloj y se capta como máximo una instrucción por ciclo, en orden.
- El banco de registros se escribe en la primera mitad del ciclo (WB) y se lee en la segunda (ID).
- Dos instrucciones no pueden estar en la misma etapa en el mismo ciclo. Si una se detiene, las que vienen detrás también.
- Se predice que los saltos no se toman, salvo con el BTB de 1 bit, que se consulta en IF y se actualiza cuando el salto se resuelve.
- Para simplificar, `sw` necesita sus dos registros al llegar a EX.

## Ideas tomadas de otros simuladores

- **WinMIPS64 y WinDLX:** el código coloreado por etapa, el BTB y las estadísticas de detenciones.
- **Ripes:** los valores que pasan por cada etapa.
- **MARS y EduMIPS64:** los puntos de parada y la velocidad de ejecución.

## Bibliografía

- John L. Hennessy y David A. Patterson. *Computer Architecture: A Quantitative Approach*, 5.ª ed. Apéndice C: «Pipelining: Basic and Intermediate Concepts».
- William Stallings. *Organización y Arquitectura de Computadores*, 7.ª ed. Capítulo 12.4: «Segmentación de instrucciones».

## Archivos

- `index.html`: la interfaz.
- `core.js`: el ensamblador y la simulación ciclo a ciclo.
- `test.js`: compara el simulador con las respuestas de los ejercicios (`node test.js`).
