(module
  ;; Input phases are measured in cycles. Fold into a quarter wave before
  ;; evaluating the sine polynomial to keep its error small across the period.
  (func $sine (param $phase f64) (result f64)
    (local $x f64)
    (local $square f64)
    (local.set $phase
      (f64.sub (local.get $phase) (f64.floor (f64.add (local.get $phase) (f64.const 0.5)))))
    (if (f64.gt (local.get $phase) (f64.const 0.25))
      (then (local.set $phase (f64.sub (f64.const 0.5) (local.get $phase))))
      (else
        (if (f64.lt (local.get $phase) (f64.const -0.25))
          (then (local.set $phase (f64.sub (f64.const -0.5) (local.get $phase)))))))
    (local.set $x (f64.mul (f64.const 6.283185307179586) (local.get $phase)))
    (local.set $square (f64.mul (local.get $x) (local.get $x)))
    (f64.mul (local.get $x)
      (f64.add (f64.const 1)
        (f64.mul (local.get $square)
          (f64.add (f64.const -0.16666666666666666)
            (f64.mul (local.get $square)
              (f64.add (f64.const 0.008333333333333333)
                (f64.mul (local.get $square)
                  (f64.add (f64.const -0.0001984126984126984)
                    (f64.mul (local.get $square) (f64.const 0.0000027557319223985893)))))))))))

  ;; Two sine operators. The modulation index is in radians.
  (func (export "fm_sample") (param $phase f64) (param $ratio f64) (param $index f64) (result f64)
    (call $sine
      (f64.add (local.get $phase)
        (f64.mul (f64.mul (local.get $index) (f64.const 0.15915494309189535))
          (call $sine (f64.mul (local.get $phase) (local.get $ratio))))))))
